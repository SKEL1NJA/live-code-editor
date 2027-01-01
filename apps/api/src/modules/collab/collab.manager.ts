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

const DEFAULT_MAX_CONNECTIONS_PER_USER = 20;
const DEFAULT_MAX_CONNECTIONS_PER_DOC = 50;
const DEFAULT_MAX_TOTAL_CONNECTIONS = 1000;
const DEFAULT_MAX_MESSAGES_PER_WINDOW = 120;
const DEFAULT_MESSAGE_WINDOW_MS = 1000;
const DEFAULT_MAX_PENDING_MESSAGES = 64;
const DEFAULT_MAX_PENDING_BYTES = 512 * 1024;
const DEFAULT_MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_DOCUMENT_CHARS = 500_000;

export interface ConnectionContext {
  roomId: string;
  fileId: string;
  userId: string;
  displayName: string;
  role: RoomRole;
  sessionId?: string;
  sessionExpiresAt?: Date;
}

export type AccessVerificationResult =
  | { status: "ok"; role: RoomRole }
  | { status: "unauthorized" | "forbidden" | "not_found" };

export interface CollabManagerOptions {
  persistence?: CollabPersistence;
  saveDebounceMs?: number;
  maxSaveDelayMs?: number;
  maxConnectionsPerUser?: number;
  maxConnectionsPerDoc?: number;
  maxTotalConnections?: number;
  maxMessagesPerWindow?: number;
  messageWindowMs?: number;
  maxPendingMessages?: number;
  maxPendingBytes?: number;
  maxBufferedBytes?: number;
  maxDocumentChars?: number;
  verifyAccess?: (ctx: {
    roomId: string;
    fileId: string;
    userId: string;
    sessionId?: string;
  }) => Promise<AccessVerificationResult>;
  onError?: (error: unknown, context: { fileId: string }) => void;
}

interface ClientConnection {
  socket: WebSocket;
  roomId: string;
  fileId: string;
  userId: string;
  displayName: string;
  role: RoomRole;
  roleUpdatedLive: boolean;
  revoked: boolean;
  sessionId?: string;
  sessionExpiresAt?: Date;
  expiryTimer: NodeJS.Timeout | null;
  windowStartMs: number;
  messagesInWindow: number;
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

export class CollabManager {
  private readonly docs = new Map<string, ActiveDoc>();
  private readonly loadingDocs = new Map<string, Promise<ActiveDoc>>();
  private readonly allConnections = new Set<ClientConnection>();
  private readonly persistence?: CollabPersistence;
  private readonly saveDebounceMs: number;
  private readonly maxSaveDelayMs: number;
  private readonly maxConnectionsPerUser: number;
  private readonly maxConnectionsPerDoc: number;
  private readonly maxTotalConnections: number;
  private readonly maxMessagesPerWindow: number;
  private readonly messageWindowMs: number;
  private readonly maxPendingMessages: number;
  private readonly maxPendingBytes: number;
  private readonly maxBufferedBytes: number;
  private readonly maxDocumentChars: number;
  private readonly verifyAccess?: CollabManagerOptions["verifyAccess"];
  private readonly onError?: (error: unknown, context: { fileId: string }) => void;
  private shuttingDown = false;

  constructor(options: CollabManagerOptions = {}) {
    this.persistence = options.persistence;
    this.saveDebounceMs = options.saveDebounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS;
    this.maxSaveDelayMs = Math.max(
      options.maxSaveDelayMs ?? this.saveDebounceMs * DEFAULT_MAX_SAVE_MULTIPLIER,
      this.saveDebounceMs
    );
    this.maxConnectionsPerUser =
      options.maxConnectionsPerUser ?? DEFAULT_MAX_CONNECTIONS_PER_USER;
    this.maxConnectionsPerDoc =
      options.maxConnectionsPerDoc ?? DEFAULT_MAX_CONNECTIONS_PER_DOC;
    this.maxTotalConnections =
      options.maxTotalConnections ?? DEFAULT_MAX_TOTAL_CONNECTIONS;
    this.maxMessagesPerWindow =
      options.maxMessagesPerWindow ?? DEFAULT_MAX_MESSAGES_PER_WINDOW;
    this.messageWindowMs = options.messageWindowMs ?? DEFAULT_MESSAGE_WINDOW_MS;
    this.maxPendingMessages =
      options.maxPendingMessages ?? DEFAULT_MAX_PENDING_MESSAGES;
    this.maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES;
    this.maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    this.maxDocumentChars = options.maxDocumentChars ?? DEFAULT_MAX_DOCUMENT_CHARS;
    this.verifyAccess = options.verifyAccess;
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

    if (!this.canAcceptConnection(userId, fileId)) {
      socket.close(1008, "Connection limit exceeded");
      return;
    }

    const pendingMessages: Uint8Array[] = [];
    let pendingBytes = 0;
    let closedBeforeReady = false;
    let activeDoc: ActiveDoc | null = null;

    const conn: ClientConnection = {
      socket,
      roomId,
      fileId,
      userId,
      displayName: ctx.displayName,
      role: ctx.role,
      roleUpdatedLive: false,
      revoked: false,
      sessionId: ctx.sessionId,
      sessionExpiresAt: ctx.sessionExpiresAt,
      expiryTimer: null,
      windowStartMs: Date.now(),
      messagesInWindow: 0,
      controlledClientIds: new Set<number>(),
    };

    this.allConnections.add(conn);
    this.scheduleSessionExpiry(conn);

    socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const data = this.normalizeMessage(raw);
      if (!data) {
        return;
      }
      if (!this.consumeMessageQuota(conn)) {
        pendingMessages.length = 0;
        pendingBytes = 0;
        if (!activeDoc) {
          closedBeforeReady = true;
          this.allConnections.delete(conn);
        }
        this.clearSessionExpiry(conn);
        socket.close(1008, "Message rate limit exceeded");
        return;
      }
      if (!activeDoc) {
        if (
          pendingMessages.length + 1 > this.maxPendingMessages ||
          pendingBytes + data.byteLength > this.maxPendingBytes
        ) {
          pendingMessages.length = 0;
          pendingBytes = 0;
          closedBeforeReady = true;
          this.allConnections.delete(conn);
          this.clearSessionExpiry(conn);
          socket.close(1008, "Pending message limit exceeded");
          return;
        }
        pendingMessages.push(data);
        pendingBytes += data.byteLength;
        return;
      }
      this.handleMessage(activeDoc, conn, data);
    });

    socket.on("close", () => {
      this.allConnections.delete(conn);
      this.clearSessionExpiry(conn);
      if (this.shuttingDown) {
        return;
      }
      if (!activeDoc) {
        closedBeforeReady = true;
        pendingMessages.length = 0;
        pendingBytes = 0;
        return;
      }
      void this.handleDisconnect(activeDoc, conn);
    });

    const accessCheckPromise = this.verifyAccess
      ? this.verifyAccess({ roomId, fileId, userId, sessionId: ctx.sessionId })
      : Promise.resolve(null);

    void Promise.all([this.getOrLoadDoc(roomId, fileId), accessCheckPromise])
      .then(([loaded, accessResult]) => {
        if (closedBeforeReady || conn.revoked || socket.readyState !== socket.OPEN) {
          this.allConnections.delete(conn);
          this.clearSessionExpiry(conn);
          pendingMessages.length = 0;
          pendingBytes = 0;
          if (loaded.connections.size === 0) {
            void this.cleanupDoc(loaded);
          }
          return;
        }

        if (accessResult !== null) {
          if (accessResult.status !== "ok") {
            conn.revoked = true;
            this.allConnections.delete(conn);
            this.clearSessionExpiry(conn);
            pendingMessages.length = 0;
            pendingBytes = 0;
            if (accessResult.status === "unauthorized") {
              socket.close(4401, "Session revoked");
            } else if (accessResult.status === "forbidden") {
              socket.close(4403, "Membership revoked");
            } else {
              socket.close(4404, "File deleted");
            }
            if (loaded.connections.size === 0) {
              void this.cleanupDoc(loaded);
            }
            return;
          }
          if (!conn.roleUpdatedLive) {
            conn.role = accessResult.role;
          }
        }

        if (loaded.deleted) {
          conn.revoked = true;
          this.allConnections.delete(conn);
          this.clearSessionExpiry(conn);
          pendingMessages.length = 0;
          pendingBytes = 0;
          socket.close(4404, "File deleted");
          return;
        }

        activeDoc = loaded;
        loaded.connections.set(socket, conn);

        const syncEncoder = encoding.createEncoder();
        encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
        syncProtocol.writeSyncStep1(syncEncoder, loaded.doc);
        this.sendBinary(conn, encoding.toUint8Array(syncEncoder));

        const existingStates = loaded.awareness.getStates();
        if (existingStates.size > 0 && socket.readyState === socket.OPEN) {
          const awarenessEncoder = encoding.createEncoder();
          encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
          encoding.writeVarUint8Array(
            awarenessEncoder,
            awarenessProtocol.encodeAwarenessUpdate(
              loaded.awareness,
              Array.from(existingStates.keys())
            )
          );
          this.sendBinary(conn, encoding.toUint8Array(awarenessEncoder));
        }

        for (const buffered of pendingMessages) {
          if (socket.readyState !== socket.OPEN) {
            break;
          }
          this.handleMessage(loaded, conn, buffered);
        }
        pendingMessages.length = 0;
        pendingBytes = 0;
      })
      .catch(() => {
        this.allConnections.delete(conn);
        this.clearSessionExpiry(conn);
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
    for (const conn of this.allConnections) {
      if (conn.roomId === normalizedRoomId && conn.userId === normalizedUserId) {
        conn.role = newRole;
        conn.roleUpdatedLive = true;
      }
    }
    for (const active of this.docs.values()) {
      if (active.roomId !== normalizedRoomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId !== normalizedUserId) {
          continue;
        }
        conn.role = newRole;
        conn.roleUpdatedLive = true;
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
    for (const conn of Array.from(this.allConnections)) {
      if (conn.sessionId === sessionId) {
        conn.revoked = true;
        this.allConnections.delete(conn);
        this.clearSessionExpiry(conn);
        conn.socket.close(4401, "Session revoked");
      }
    }
    for (const active of this.docs.values()) {
      for (const conn of active.connections.values()) {
        if (conn.sessionId === sessionId) {
          conn.revoked = true;
          this.clearSessionExpiry(conn);
          conn.socket.close(4401, "Session revoked");
        }
      }
    }
  }

  revokeRoomMember(roomId: string, userId: string) {
    const normalizedRoomId = normalizeId(roomId);
    const normalizedUserId = normalizeId(userId);
    for (const conn of Array.from(this.allConnections)) {
      if (conn.roomId === normalizedRoomId && conn.userId === normalizedUserId) {
        conn.revoked = true;
        this.allConnections.delete(conn);
        this.clearSessionExpiry(conn);
        conn.socket.close(4403, "Membership revoked");
      }
    }
    for (const active of this.docs.values()) {
      if (active.roomId !== normalizedRoomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId === normalizedUserId) {
          conn.revoked = true;
          this.clearSessionExpiry(conn);
          conn.socket.close(4403, "Membership revoked");
        }
      }
    }
  }

  closeFileConnections(fileId: string) {
    const normalizedFileId = normalizeId(fileId);
    for (const conn of Array.from(this.allConnections)) {
      if (conn.fileId === normalizedFileId) {
        conn.revoked = true;
        this.allConnections.delete(conn);
        this.clearSessionExpiry(conn);
        conn.socket.close(4404, "File deleted");
      }
    }
    const active = this.docs.get(normalizedFileId);
    if (!active) {
      return;
    }
    active.deleted = true;
    active.dirty = false;
    this.clearSaveTimers(active);
    for (const conn of active.connections.values()) {
      conn.revoked = true;
      this.clearSessionExpiry(conn);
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
    for (const conn of this.allConnections) {
      this.clearSessionExpiry(conn);
      if (conn.socket.readyState === conn.socket.OPEN) {
        conn.socket.close(1001, "Server shutting down");
      }
    }
    this.allConnections.clear();
    for (const active of this.docs.values()) {
      this.clearSaveTimers(active);
      for (const conn of active.connections.values()) {
        this.clearSessionExpiry(conn);
        if (conn.socket.readyState === conn.socket.OPEN) {
          conn.socket.close(1001, "Server shutting down");
        }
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
          this.sendBinary(conn, payload);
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
        this.handleSyncMessage(active, conn, decoder, data);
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
    decoder: decoding.Decoder,
    rawData: Uint8Array
  ) {
    const syncMessageType = decoding.readVarUint(decoder);

    if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncStep1(decoder, encoder, active.doc);
      this.sendBinary(conn, encoding.toUint8Array(encoder));
      return;
    }

    if (!canWrite(conn.role)) {
      return;
    }

    if (
      syncMessageType === syncProtocol.messageYjsSyncStep2 ||
      syncMessageType === syncProtocol.messageYjsUpdate
    ) {
      if (this.exceedsDocumentSizeLimit(active, syncMessageType, rawData)) {
        this.clearSessionExpiry(conn);
        conn.socket.close(1009, "Document size limit exceeded");
        return;
      }
    }

    if (syncMessageType === syncProtocol.messageYjsSyncStep2) {
      syncProtocol.readSyncStep2(decoder, active.doc, conn);
    } else if (syncMessageType === syncProtocol.messageYjsUpdate) {
      syncProtocol.readUpdate(decoder, active.doc, conn);
    }
  }

  private exceedsDocumentSizeLimit(
    active: ActiveDoc,
    syncMessageType: number,
    rawData: Uint8Array
  ): boolean {
    const currentLength = active.doc.getText("content").length;
    if (currentLength + rawData.byteLength <= this.maxDocumentChars) {
      return false;
    }

    const tempDoc = new Y.Doc();
    try {
      Y.applyUpdate(tempDoc, Y.encodeStateAsUpdate(active.doc));
      const tempDecoder = decoding.createDecoder(rawData);
      decoding.readVarUint(tempDecoder);
      decoding.readVarUint(tempDecoder);
      if (syncMessageType === syncProtocol.messageYjsSyncStep2) {
        syncProtocol.readSyncStep2(tempDecoder, tempDoc, null);
      } else {
        syncProtocol.readUpdate(tempDecoder, tempDoc, null);
      }
      return tempDoc.getText("content").length > this.maxDocumentChars;
    } finally {
      tempDoc.destroy();
    }
  }

  private canAcceptConnection(userId: string, fileId: string): boolean {
    if (this.allConnections.size >= this.maxTotalConnections) {
      return false;
    }

    let userConnections = 0;
    let docConnections = 0;
    for (const existing of this.allConnections) {
      if (existing.userId === userId) {
        userConnections += 1;
        if (userConnections >= this.maxConnectionsPerUser) {
          return false;
        }
      }
      if (existing.fileId === fileId) {
        docConnections += 1;
        if (docConnections >= this.maxConnectionsPerDoc) {
          return false;
        }
      }
    }

    return true;
  }

  private consumeMessageQuota(conn: ClientConnection): boolean {
    const now = Date.now();
    if (now - conn.windowStartMs >= this.messageWindowMs) {
      conn.windowStartMs = now;
      conn.messagesInWindow = 0;
    }
    conn.messagesInWindow += 1;
    return conn.messagesInWindow <= this.maxMessagesPerWindow;
  }

  private sendBinary(conn: ClientConnection, payload: Uint8Array) {
    if (conn.socket.readyState !== conn.socket.OPEN) {
      return;
    }
    const buffered =
      typeof conn.socket.bufferedAmount === "number" ? conn.socket.bufferedAmount : 0;
    if (buffered + payload.byteLength > this.maxBufferedBytes) {
      this.clearSessionExpiry(conn);
      conn.socket.close(1008, "Outgoing buffer limit exceeded");
      return;
    }
    conn.socket.send(payload);
  }

  private async handleDisconnect(active: ActiveDoc, conn: ClientConnection) {
    this.allConnections.delete(conn);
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
      this.sendBinary(conn, payload);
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
