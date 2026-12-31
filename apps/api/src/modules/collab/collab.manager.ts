import type { RoomRole } from "@prisma/client";
import type { WebSocket } from "ws";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

export interface ConnectionContext {
  roomId: string;
  fileId: string;
  userId: string;
  displayName: string;
  role: RoomRole;
}

interface ClientConnection {
  socket: WebSocket;
  userId: string;
  displayName: string;
  role: RoomRole;
  controlledClientIds: Set<number>;
}

interface ActiveDoc {
  roomId: string;
  fileId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  connections: Map<WebSocket, ClientConnection>;
}

function canWrite(role: RoomRole): boolean {
  return role === "OWNER" || role === "EDITOR";
}

function sendBinary(socket: WebSocket, payload: Uint8Array) {
  if (socket.readyState === socket.OPEN) {
    socket.send(payload);
  }
}

export class CollabManager {
  private readonly docs = new Map<string, ActiveDoc>();

  attachConnection(socket: WebSocket, ctx: ConnectionContext) {
    const active = this.getOrCreateDoc(ctx.roomId, ctx.fileId);

    const conn: ClientConnection = {
      socket,
      userId: ctx.userId,
      displayName: ctx.displayName,
      role: ctx.role,
      controlledClientIds: new Set<number>(),
    };

    active.connections.set(socket, conn);

    socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const data = this.normalizeMessage(raw);
      if (!data) {
        return;
      }
      this.handleMessage(active, conn, data);
    });

    socket.on("close", () => {
      this.handleDisconnect(active, conn);
    });

    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, active.doc);
    sendBinary(socket, encoding.toUint8Array(syncEncoder));

    const existingStates = active.awareness.getStates();
    if (existingStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          active.awareness,
          Array.from(existingStates.keys())
        )
      );
      sendBinary(socket, encoding.toUint8Array(awarenessEncoder));
    }
  }

  updateRoomMemberRole(roomId: string, userId: string, newRole: RoomRole) {
    for (const active of this.docs.values()) {
      if (active.roomId !== roomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId !== userId) {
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

  revokeRoomMember(roomId: string, userId: string) {
    for (const active of this.docs.values()) {
      if (active.roomId !== roomId) {
        continue;
      }
      for (const conn of active.connections.values()) {
        if (conn.userId === userId) {
          conn.socket.close(4403, "Membership revoked");
        }
      }
    }
  }

  closeFileConnections(fileId: string) {
    const active = this.docs.get(fileId);
    if (!active) {
      return;
    }
    for (const conn of active.connections.values()) {
      conn.socket.close(4404, "File deleted");
    }
  }

  closeAll() {
    for (const active of this.docs.values()) {
      for (const conn of active.connections.values()) {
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

  private getOrCreateDoc(roomId: string, fileId: string): ActiveDoc {
    const existing = this.docs.get(fileId);
    if (existing) {
      return existing;
    }

    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);

    const active: ActiveDoc = {
      roomId,
      fileId,
      doc,
      awareness,
      connections: new Map(),
    };

    doc.on("update", (update: Uint8Array, origin: unknown) => {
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

  private handleMessage(active: ActiveDoc, conn: ClientConnection, data: Uint8Array) {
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

  private handleDisconnect(active: ActiveDoc, conn: ClientConnection) {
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

  private isClientConnection(value: unknown): value is ClientConnection {
    return (
      typeof value === "object" &&
      value !== null &&
      "socket" in value &&
      "controlledClientIds" in value
    );
  }
}
