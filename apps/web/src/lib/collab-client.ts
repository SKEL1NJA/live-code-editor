import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { RoomRoleSchema, type RoomRole } from "@live-code-editor/shared";
import { colorForUser } from "./collab-colors";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const SOCKET_OPEN = 1;

export type CollabStatus = "connecting" | "connected" | "reconnecting" | "closed";
export type CollabCloseReason = "revoked" | "deleted" | "unauthorized";
export type AccessCheckResult =
  | "ok"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "unreachable";

export interface PresenceUser {
  userId: string;
  name: string;
  role: RoomRole | null;
  color: string;
}

export interface CollabSnapshot {
  status: CollabStatus;
  hasSynced: boolean;
  hasUnsyncedChanges: boolean;
  closeReason: CollabCloseReason | null;
  attempt: number;
  presence: PresenceUser[];
}

export interface CollabClientOptions {
  url: string;
  selfUserId: string;
  checkAccess: () => Promise<AccessCheckResult>;
  createSocket?: (url: string) => WebSocket;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

const CLOSE_CODE_REASONS: Record<number, CollabCloseReason> = {
  4401: "unauthorized",
  4403: "revoked",
  4404: "deleted",
};

const ACCESS_REASONS: Partial<Record<AccessCheckResult, CollabCloseReason>> = {
  unauthorized: "unauthorized",
  forbidden: "revoked",
  not_found: "deleted",
};

export const IDLE_SNAPSHOT: CollabSnapshot = {
  status: "connecting",
  hasSynced: false,
  hasUnsyncedChanges: false,
  closeReason: null,
  attempt: 0,
  presence: [],
};

export function buildCollabUrl(roomId: string, fileId: string): string {
  const configured = (import.meta.env.VITE_WS_BASE_URL as string | undefined)?.replace(
    /\/$/,
    ""
  );
  const base =
    configured ??
    `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
  return `${base}/ws/rooms/${roomId}/files/${fileId}`;
}

export class CollabClient {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly text = this.doc.getText("content");

  private readonly remoteOrigin = Symbol("remote");
  private readonly listeners = new Set<() => void>();
  private readonly options: CollabClientOptions;
  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private snapshot: CollabSnapshot = IDLE_SNAPSHOT;

  constructor(options: CollabClientOptions) {
    this.options = options;

    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this.remoteOrigin) {
        return;
      }
      if (!this.socket || this.socket.readyState !== SOCKET_OPEN) {
        if (!this.snapshot.hasUnsyncedChanges) {
          this.update({ hasUnsyncedChanges: true });
        }
        return;
      }
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.send(encoding.toUint8Array(encoder));
    });

    this.awareness.on(
      "update",
      (
        {
          added,
          updated,
          removed,
        }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        if (origin === this.remoteOrigin) {
          return;
        }
        this.sendAwareness([...added, ...updated, ...removed]);
      }
    );

    this.awareness.on(
      "change",
      ({ added, updated }: { added: number[]; updated: number[]; removed: number[] }) => {
        this.normalizeRemoteStates([...added, ...updated]);
        this.refreshPresence();
      }
    );
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): CollabSnapshot => this.snapshot;

  setLocalUser(displayName: string, userId: string) {
    const palette = colorForUser(userId);
    this.awareness.setLocalStateField("user", {
      name: displayName,
      color: palette.color,
      colorLight: palette.light,
    });
  }

  connect() {
    if (this.destroyed) {
      return;
    }
    this.clearRetryTimer();

    let socket: WebSocket;
    try {
      socket = this.options.createSocket
        ? this.options.createSocket(this.options.url)
        : new WebSocket(this.options.url);
    } catch {
      void this.handleClose(1006);
      return;
    }

    socket.binaryType = "arraybuffer";
    this.socket = socket;

    socket.onopen = () => {
      if (socket !== this.socket) {
        return;
      }
      this.update({ status: "connected", attempt: 0 });

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      this.send(encoding.toUint8Array(encoder));

      if (this.awareness.getLocalState() !== null) {
        this.sendAwareness([this.awareness.clientID]);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (socket !== this.socket) {
        return;
      }
      const data: unknown = event.data;
      if (data instanceof ArrayBuffer) {
        this.handleMessage(new Uint8Array(data));
      } else if (data instanceof Uint8Array) {
        this.handleMessage(data);
      }
    };

    socket.onclose = (event: CloseEvent) => {
      if (socket !== this.socket) {
        return;
      }
      this.socket = null;
      void this.handleClose(event.code);
    };

    socket.onerror = () => {};
  }

  retryNow() {
    if (this.destroyed || this.socket || this.snapshot.status !== "reconnecting") {
      return;
    }
    this.connect();
  }

  destroy() {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.clearRetryTimer();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.awareness.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }

  private send(payload: Uint8Array) {
    if (this.socket && this.socket.readyState === SOCKET_OPEN) {
      this.socket.send(payload);
    }
  }

  private sendAwareness(clientIds: number[]) {
    if (clientIds.length === 0) {
      return;
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, clientIds)
    );
    this.send(encoding.toUint8Array(encoder));
  }

  private handleMessage(data: Uint8Array) {
    try {
      const decoder = decoding.createDecoder(data);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        const syncType = syncProtocol.readSyncMessage(
          decoder,
          encoder,
          this.doc,
          this.remoteOrigin
        );
        if (encoding.length(encoder) > 1) {
          this.send(encoding.toUint8Array(encoder));
        }
        if (syncType === syncProtocol.messageYjsSyncStep2) {
          if (!this.snapshot.hasSynced || this.snapshot.hasUnsyncedChanges) {
            this.update({ hasSynced: true, hasUnsyncedChanges: false });
          }
        }
        return;
      }

      if (messageType === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(
          this.awareness,
          decoding.readVarUint8Array(decoder),
          this.remoteOrigin
        );
      }
    } catch {
      return;
    }
  }

  private async handleClose(code: number) {
    this.dropRemoteAwareness();

    const knownReason = CLOSE_CODE_REASONS[code];
    if (knownReason) {
      this.update({ status: "closed", closeReason: knownReason });
      return;
    }
    if (this.destroyed) {
      return;
    }

    const attempt = this.snapshot.attempt + 1;
    this.update({ status: "reconnecting", attempt });

    const access = await this.options.checkAccess();
    if (this.destroyed) {
      return;
    }
    const accessReason = ACCESS_REASONS[access];
    if (accessReason) {
      this.update({ status: "closed", closeReason: accessReason });
      return;
    }

    const base = this.options.baseDelayMs ?? 1000;
    const max = this.options.maxDelayMs ?? 15000;
    const delay = Math.min(base * 2 ** (attempt - 1), max);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private dropRemoteAwareness() {
    const others = Array.from(this.awareness.getStates().keys()).filter(
      (id) => id !== this.awareness.clientID
    );
    if (others.length > 0) {
      awarenessProtocol.removeAwarenessStates(this.awareness, others, this.remoteOrigin);
    }
  }

  private normalizeRemoteStates(clientIds: number[]) {
    const states = this.awareness.getStates();
    for (const clientId of clientIds) {
      if (clientId === this.awareness.clientID) {
        continue;
      }
      const state = states.get(clientId);
      const user = state?.user;
      if (!state || !user || typeof user.id !== "string") {
        continue;
      }
      const palette = colorForUser(user.id);
      state.user = {
        ...user,
        name: typeof user.displayName === "string" ? user.displayName : "Anonymous",
        color: palette.color,
        colorLight: palette.light,
      };
    }
  }

  private computePresence(): PresenceUser[] {
    const seen = new Map<string, PresenceUser>();
    for (const [clientId, state] of this.awareness.getStates()) {
      if (clientId === this.awareness.clientID) {
        continue;
      }
      const user = state?.user;
      if (
        !user ||
        typeof user.id !== "string" ||
        user.id === this.options.selfUserId ||
        seen.has(user.id)
      ) {
        continue;
      }
      const role = RoomRoleSchema.safeParse(user.role);
      seen.set(user.id, {
        userId: user.id,
        name:
          typeof user.displayName === "string"
            ? user.displayName
            : typeof user.name === "string"
              ? user.name
              : "Anonymous",
        role: role.success ? role.data : null,
        color: colorForUser(user.id).color,
      });
    }
    return Array.from(seen.values());
  }

  private refreshPresence() {
    const next = this.computePresence();
    if (JSON.stringify(next) !== JSON.stringify(this.snapshot.presence)) {
      this.update({ presence: next });
    }
  }

  private clearRetryTimer() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private update(patch: Partial<CollabSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
