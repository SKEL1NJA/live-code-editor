import type { RoomRole } from "@prisma/client";
import type { WebSocket } from "ws";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { CollabPersistence } from "./collab.persistence.js";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

const PERSISTENCE_ORIGIN = Symbol("persistence");
const DEFAULT_SAVE_DEBOUNCE_MS = 1000;
const DEFAULT_MAX_SAVE_MULTIPLIER = 5;
const MAX_SAVE_RETRY_DELAY_MS = 30_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface ConnectionContext {
  roomId: string;
  fileId: string;
  userId: string;
  displayName: string;
  role: RoomRole;
  sessionId?: string;
  sessionExpiresAt?: Date;
}

export interface CollabManagerOptions {
  persistence?: CollabPersistence;
  saveDebounceMs?: number;
  maxSaveDelayMs?: number;
  onError?: (error: unknown, context: { fileId: string }) => void;
}

interface ClientConnection {
  socket: WebSocket;
  userId: string;
  displayName: string;
  role: RoomRole;
  sessionId?: string;
  sessionExpiresAt?: Date;
  expiryTimer: NodeJS.Timeout | null;
  controlledClientIds: Set<number>;
}

interface ActiveDoc {
  roomId: string;
  fileId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  connections: Map<WebSocket, ClientConnection>;
  dirty: boolean;
  deleted: boolean;
  failedSaveCount: number;
  saveTimer: NodeJS.Timeout | null;
  maxSaveTimer: NodeJS.Timeout | null;
  saveInFlight: Promise<void> | null;
}

function canWrite(role: RoomRole): boolean {
  return role === "OWNER" || role === "EDITOR";
}

function normalizeId(id: string): string {
  return id.toLowerCase();
}

function sendBinary(socket: WebSocket, payload: Uint8Array) {
  if (socket.readyState === socket.OPEN) {
    socket.send(payload);
  }
}

export class CollabManager {
  private readonly docs = new Map<string, ActiveDoc>();
  private readonly loadingDocs = new Map<string, Promise<ActiveDoc>>();
  private readonly persistence?: CollabPersistence;
  private readonly saveDebounceMs: number;
  private readonly maxSaveDelayMs: number;
  private readonly onError?: (error: unknown, context: { fileId: string }) => void;
  private shuttingDown = false;

  constructor(options: CollabManagerOptions = {}) {
    this.persistence = options.persistence;
    this.saveDebounceMs = options.saveDebounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS;
    this.maxSaveDelayMs = Math.max(
      options.maxSaveDelayMs ?? this.saveDebounceMs * DEFAULT_MAX_SAVE_MULTIPLIER,
      this.saveDebounceMs
    );
    this.onError = options.onError;
  }

  attachConnection(socket: WebSocket, ctx: ConnectionContext) {
    if (ctx.sessionExpiresAt && ctx.sessionExpiresAt.getTime() <= Date.now()) {
      socket.close(4401, "Session expired");
      return;
    }

    const roomId = normalizeId(ctx.roomId);
    const fileId = normalizeId(ctx.fileId);
    const userId = normalizeId(ctx.userId);
    const pendingMessages: Uint8Array[] = [];
    let closedBeforeReady = false;
    let activeDoc: ActiveDoc | null = null;

    const conn: ClientConnection = {
      socket,
      userId,
      displayName: ctx.displayName,
      role: ctx.role,
      sessionId: ctx.sessionId,
      sessionExpiresAt: ctx.sessionExpiresAt,
      expiryTimer: null,
      controlledClientIds: new Set<number>(),
    };

    this.scheduleSessionExpiry(conn);

    socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const data = this.normalizeMessage(raw);
      if (!data) {
        return;
      }
      if (!activeDoc) {
        pendingMessages.push(data);
        return;
      }
      this.handleMessage(activeDoc, conn, data);
    });

    socket.on("close", () => {
      this.clearSessionExpiry(conn);
      if (this.shuttingDown) {
        return;
      }
      if (!activeDoc) {
        closedBeforeReady = true;
        return;
      }
      void this.handleDisconnect(activeDoc, conn);
    });

    void this.getOrLoadDoc(roomId, fileId)
      .then((loaded) => {
        if (closedBeforeReady || socket.readyState !== socket.OPEN) {
          if (loaded.connections.size === 0) {
            void this.cleanupDoc(loaded);
          }
          return;
        }

        activeDoc = loaded;
        loaded.connections.set(socket, conn);

        const syncEncoder = encoding.createEncoder();
        encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
        syncProtocol.writeSyncStep1(syncEncoder, loaded.doc);
        sendBinary(socket, encoding.toUint8Array(syncEncoder));

        const existingStates = loaded.awareness.getStates();
        if (existingStates.size > 0) {
          const awarenessEncoder = encoding.createEncoder();
          encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
          encoding.writeVarUint8Array(
            awarenessEncoder,
            awarenessProtocol.encodeAwarenessUpdate(
              loaded.awareness,
              Array.from(existingStates.keys())
            )
          );
          sendBinary(socket, encoding.toUint8Array(awarenessEncoder));
        }

        for (const buffered of pendingMessages) {
          this.handleMessage(loaded, conn, buffered);
        }
        pendingMessages.length = 0;
      })
      .catch(() => {
        if (socket.readyState === socket.OPEN) {
          socket.close(1011, "Failed to load document");
        }
      });
  }

  getLiveContent(fileId: string): string | null {
    const active = this.docs.get(normalizeId(fileId));
    if (!active || active.deleted) {
      return null;
    }
    return active.doc.getText("content").toString();
  }

  updateRoomMemberRole(roomId: string, userId: string, newRole: RoomRole) {
    const normalizedRoomId = normalizeId(roomId);
    const normalizedUserId = normalizeId(userId);
    for (const active of this.docs.values()) {
      if (active.roomId !== normalizedRoomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId !== normalizedUserId) {
          continue;
        }
        conn.role = newRole;
        const updatedClientIds: number[] = [];
        for (const clientId of conn.controlledClientIds) {
          const state = active.awareness.states.get(clientId);
          if (state && typeof state === "object") {
            state.user = {
              id: conn.userId,
              displayName: conn.displayName,
              role: newRole,
            };
            updatedClientIds.push(clientId);
          }
        }
        if (updatedClientIds.length > 0) {
          this.broadcastAwareness(active, updatedClientIds);
        }
      }
    }
  }

  revokeSession(sessionId: string) {
    for (const active of this.docs.values()) {
      for (const conn of active.connections.values()) {
        if (conn.sessionId === sessionId) {
          this.clearSessionExpiry(conn);
          conn.socket.close(4401, "Session revoked");
        }
      }
    }
  }

  revokeRoomMember(roomId: string, userId: string) {
    const normalizedRoomId = normalizeId(roomId);
    const normalizedUserId = normalizeId(userId);
    for (const active of this.docs.values()) {
      if (active.roomId !== normalizedRoomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId === normalizedUserId) {
          conn.socket.close(4403, "Membership revoked");
        }
      }
    }
  }

  closeFileConnections(fileId: string) {
    const active = this.docs.get(normalizeId(fileId));
    if (!active) {
      return;
    }
    active.deleted = true;
    active.dirty = false;
    this.clearSaveTimers(active);
    for (const conn of active.connections.values()) {
      conn.socket.close(4404, "File deleted");
    }
  }

  async flushAll(): Promise<void> {
    const flushes = Array.from(this.docs.values()).map((active) => this.flushDoc(active));
    await Promise.all(flushes);
  }

  async closeAll(): Promise<void> {
    this.shuttingDown = true;
    await this.flushAll();
    for (const active of this.docs.values()) {
      this.clearSaveTimers(active);
      for (const conn of active.connections.values()) {
        this.clearSessionExpiry(conn);
        conn.socket.close(1001, "Server shutting down");
      }
      active.awareness.destroy();
      active.doc.destroy();
    }
    this.docs.clear();
  }

  getActiveDocCount(): number {
    return this.docs.size;
  }

  private async getOrLoadDoc(roomId: string, fileId: string): Promise<ActiveDoc> {
    const normalizedRoomId = normalizeId(roomId);
    const normalizedFileId = normalizeId(fileId);
    const existing = this.docs.get(normalizedFileId);
    if (existing) {
      return existing;
    }

    const inFlight = this.loadingDocs.get(normalizedFileId);
    if (inFlight) {
      return inFlight;
    }

    const loadPromise = this.createAndHydrateDoc(normalizedRoomId, normalizedFileId).finally(() => {
      this.loadingDocs.delete(normalizedFileId);
    });
    this.loadingDocs.set(normalizedFileId, loadPromise);
    return loadPromise;
  }

  private async createAndHydrateDoc(roomId: string, fileId: string): Promise<ActiveDoc> {
    const doc = new Y.Doc();

    if (this.persistence) {
      const persisted = await this.persistence.loadFileState(fileId);
      if (persisted) {
        if (persisted.yjsState && persisted.yjsState.byteLength > 0) {
          Y.applyUpdate(doc, persisted.yjsState, PERSISTENCE_ORIGIN);
        } else if (persisted.content.length > 0) {
          doc.transact(() => {
            doc.getText("content").insert(0, persisted.content);
          }, PERSISTENCE_ORIGIN);
        }
      }
    }

    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);

    const active: ActiveDoc = {
      roomId,
      fileId,
      doc,
      awareness,
      connections: new Map(),
      dirty: false,
      deleted: false,
      failedSaveCount: 0,
      saveTimer: null,
      maxSaveTimer: null,
      saveInFlight: null,
    };

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === PERSISTENCE_ORIGIN) {
        return;
      }

      if (!active.deleted) {
        active.dirty = true;
        this.scheduleSave(active);
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const payload = encoding.toUint8Array(encoder);

      for (const conn of active.connections.values()) {
        if (conn !== origin) {
          sendBinary(conn.socket, payload);
        }
      }
    });

    awareness.on(
      "update",
      (
        {
          added,
          updated,
          removed,
        }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        const changed = [...added, ...updated, ...removed];
        if (origin && this.isClientConnection(origin)) {
          for (const clientId of added) {
            origin.controlledClientIds.add(clientId);
          }
          for (const clientId of updated) {
            origin.controlledClientIds.add(clientId);
          }
          for (const clientId of removed) {
            origin.controlledClientIds.delete(clientId);
          }
          for (const clientId of [...added, ...updated]) {
            const state = active.awareness.states.get(clientId);
            if (state && typeof state === "object") {
              state.user = {
                id: origin.userId,
                displayName: origin.displayName,
                role: origin.role,
              };
            }
          }
        }
        if (changed.length > 0) {
          this.broadcastAwareness(active, changed);
        }
      }
    );

    this.docs.set(fileId, active);
    return active;
  }

  private clearSaveTimers(active: ActiveDoc) {
    if (active.saveTimer) {
      clearTimeout(active.saveTimer);
      active.saveTimer = null;
    }
    if (active.maxSaveTimer) {
      clearTimeout(active.maxSaveTimer);
      active.maxSaveTimer = null;
    }
  }

  private triggerScheduledFlush(active: ActiveDoc) {
    if (active.connections.size === 0) {
      void this.cleanupDoc(active);
    } else {
      void this.flushDoc(active);
    }
  }

  private scheduleSave(active: ActiveDoc) {
    if (!this.persistence || active.deleted || this.shuttingDown) {
      return;
    }
    if (active.saveTimer) {
      clearTimeout(active.saveTimer);
    }
    active.saveTimer = setTimeout(() => {
      active.saveTimer = null;
      this.triggerScheduledFlush(active);
    }, this.saveDebounceMs);

    if (!active.maxSaveTimer) {
      active.maxSaveTimer = setTimeout(() => {
        active.maxSaveTimer = null;
        this.triggerScheduledFlush(active);
      }, this.maxSaveDelayMs);
    }
  }

  private scheduleSaveRetry(active: ActiveDoc) {
    if (!this.persistence || active.deleted || this.shuttingDown || active.saveTimer) {
      return;
    }
    const exponent = Math.min(Math.max(active.failedSaveCount - 1, 0), 5);
    const retryDelayMs = Math.min(this.saveDebounceMs * 2 ** exponent, MAX_SAVE_RETRY_DELAY_MS);
    active.saveTimer = setTimeout(() => {
      active.saveTimer = null;
      this.triggerScheduledFlush(active);
    }, retryDelayMs);
  }

  private async flushDoc(active: ActiveDoc): Promise<void> {
    if (!this.persistence || active.deleted) {
      return;
    }

    this.clearSaveTimers(active);

    if (active.saveInFlight) {
      try {
        await active.saveInFlight;
      } catch {
        // Handled by the original in-flight flush call
      }
    }

    while (active.dirty && !active.deleted) {
      this.clearSaveTimers(active);
      active.dirty = false;
      const content = active.doc.getText("content").toString();
      const yjsState = Y.encodeStateAsUpdate(active.doc);

      const writePromise = this.persistence.saveFileState(active.fileId, content, yjsState);
      active.saveInFlight = writePromise;
      try {
        await writePromise;
        active.failedSaveCount = 0;
      } catch (error) {
        if (!active.deleted) {
          active.dirty = true;
          active.failedSaveCount += 1;
        }
        this.onError?.(error, { fileId: active.fileId });
        this.scheduleSaveRetry(active);
        break;
      } finally {
        if (active.saveInFlight === writePromise) {
          active.saveInFlight = null;
        }
      }
    }
  }

  private handleMessage(active: ActiveDoc, conn: ClientConnection, data: Uint8Array) {
    if (conn.sessionExpiresAt && conn.sessionExpiresAt.getTime() <= Date.now()) {
      this.clearSessionExpiry(conn);
      conn.socket.close(4401, "Session expired");
      return;
    }

    try {
      const decoder = decoding.createDecoder(data);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === MESSAGE_SYNC) {
        this.handleSyncMessage(active, conn, decoder);
        return;
      }

      if (messageType === MESSAGE_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(active.awareness, update, conn);
      }
    } catch {
      conn.socket.close(1003, "Malformed protocol message");
    }
  }

  private handleSyncMessage(
    active: ActiveDoc,
    conn: ClientConnection,
    decoder: decoding.Decoder
  ) {
    const syncMessageType = decoding.readVarUint(decoder);

    if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncStep1(decoder, encoder, active.doc);
      sendBinary(conn.socket, encoding.toUint8Array(encoder));
      return;
    }

    if (!canWrite(conn.role)) {
      return;
    }

    if (syncMessageType === syncProtocol.messageYjsSyncStep2) {
      syncProtocol.readSyncStep2(decoder, active.doc, conn);
    } else if (syncMessageType === syncProtocol.messageYjsUpdate) {
      syncProtocol.readUpdate(decoder, active.doc, conn);
    }
  }

  private async handleDisconnect(active: ActiveDoc, conn: ClientConnection) {
    this.clearSessionExpiry(conn);
    active.connections.delete(conn.socket);

    if (conn.controlledClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        active.awareness,
        Array.from(conn.controlledClientIds),
        null
      );
      conn.controlledClientIds.clear();
    }

    if (active.connections.size === 0) {
      await this.cleanupDoc(active);
    }
  }

  private async cleanupDoc(active: ActiveDoc) {
    await this.flushDoc(active);
    if (active.connections.size > 0) {
      return;
    }
    if (active.dirty && !active.deleted && !this.shuttingDown) {
      return;
    }
    this.clearSaveTimers(active);
    if (this.docs.get(active.fileId) === active) {
      active.awareness.destroy();
      active.doc.destroy();
      this.docs.delete(active.fileId);
    }
  }

  private broadcastAwareness(active: ActiveDoc, clientIds: number[]) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(active.awareness, clientIds)
    );
    const payload = encoding.toUint8Array(encoder);

    for (const conn of active.connections.values()) {
      sendBinary(conn.socket, payload);
    }
  }

  private normalizeMessage(raw: Buffer | ArrayBuffer | Buffer[]): Uint8Array | null {
    if (raw instanceof Uint8Array) {
      return raw;
    }
    if (raw instanceof ArrayBuffer) {
      return new Uint8Array(raw);
    }
    if (Array.isArray(raw)) {
      return Buffer.concat(raw);
    }
    return null;
  }

  private scheduleSessionExpiry(conn: ClientConnection) {
    this.clearSessionExpiry(conn);
    if (!conn.sessionExpiresAt) {
      return;
    }

    const remainingMs = conn.sessionExpiresAt.getTime() - Date.now();
    if (remainingMs <= 0) {
      conn.socket.close(4401, "Session expired");
      return;
    }

    const delayMs = Math.min(remainingMs, MAX_TIMEOUT_MS);
    conn.expiryTimer = setTimeout(() => {
      conn.expiryTimer = null;
      if (conn.sessionExpiresAt && conn.sessionExpiresAt.getTime() > Date.now()) {
        this.scheduleSessionExpiry(conn);
        return;
      }
      if (conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.close(4401, "Session expired");
      }
    }, delayMs);
    conn.expiryTimer.unref?.();
  }

  private clearSessionExpiry(conn: ClientConnection) {
    if (conn.expiryTimer) {
      clearTimeout(conn.expiryTimer);
      conn.expiryTimer = null;
    }
  }

  private isClientConnection(value: unknown): value is ClientConnection {
    return (
      typeof value === "object" &&
      value !== null &&
      "socket" in value &&
      "controlledClientIds" in value
    );
  }
}
