import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import {
  CollabManager,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
} from "../src/modules/collab/collab.manager.js";

function createFakeSocket(initialBufferedAmount = 0) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: initialBufferedAmount,
    close: vi.fn(() => {
      socket.readyState = 3;
      for (const fn of listeners.get("close") ?? []) {
        fn();
      }
    }),
    send: vi.fn(),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return socket;
    },
    emitMessage: (payload: Uint8Array) => {
      for (const fn of listeners.get("message") ?? []) {
        fn(Buffer.from(payload));
      }
    },
  };

  return {
    raw: socket,
    socket: socket as unknown as WebSocket,
    close: socket.close,
    send: socket.send,
    emitMessage: socket.emitMessage,
  };
}

function encodeAwarenessPing(doc: Y.Doc): Uint8Array {
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalStateField("cursor", { head: 1 });
  const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]);
  awareness.destroy();

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

describe("CollabManager WebSocket resource limits (Finding 7)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("enforces per-user connection limits", async () => {
    const manager = new CollabManager({
      maxConnectionsPerUser: 2,
    }
  );

    const c1 = createFakeSocket();
    const c2 = createFakeSocket();
    const c3 = createFakeSocket();

    manager.attachConnection(c1.socket, { roomId, fileId, userId, displayName: "A", role: "EDITOR" });
    manager.attachConnection(c2.socket, { roomId, fileId, userId, displayName: "A", role: "EDITOR" });
    manager.attachConnection(c3.socket, { roomId, fileId, userId, displayName: "A", role: "EDITOR" });

    expect(c1.close).not.toHaveBeenCalled();
    expect(c2.close).not.toHaveBeenCalled();
    expect(c3.close).toHaveBeenCalledWith(1008, expect.stringMatching(/connection limit/i));

    await manager.closeAll();
  });

  it("enforces per-connection message rate limits", async () => {
    const manager = new CollabManager({
      maxMessagesPerWindow: 3,
      messageWindowMs: 1000,
    }
  );

    const client = createFakeSocket();
    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "A",
      role: "EDITOR",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    const doc = new Y.Doc();
    const frame = encodeAwarenessPing(doc);
    doc.destroy();

    client.emitMessage(frame);
    client.emitMessage(frame);
    client.emitMessage(frame);
    expect(client.close).not.toHaveBeenCalled();

    client.emitMessage(frame);
    expect(client.close).toHaveBeenCalledWith(1008, expect.stringMatching(/rate limit/i));

    await manager.closeAll();
  });

  it("caps pending messages buffered while document is loading", async () => {
    let resolveLoad!: (val: { content: string; yjsState: null }) => void;
    const manager = new CollabManager({
      persistence: {
        loadFileState: () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
        saveFileState: async () => {},
      },
      maxPendingMessages: 2,
    }
  );

    const client = createFakeSocket();
    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "A",
      role: "EDITOR",
    });

    const payload = new Uint8Array([1, 2, 3]);
    client.emitMessage(payload);
    client.emitMessage(payload);
    expect(client.close).not.toHaveBeenCalled();

    client.emitMessage(payload);
    expect(client.close).toHaveBeenCalledWith(1008, expect.stringMatching(/pending/i));

    resolveLoad({ content: "", yjsState: null });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await manager.closeAll();
  });

  it("disconnects slow consumers whose outgoing buffer exceeds maxBufferedBytes", async () => {
    const manager = new CollabManager({
      maxBufferedBytes: 64,
    }
  );

    const sender = createFakeSocket(0);
    const slowReceiver = createFakeSocket(100);

    manager.attachConnection(sender.socket, {
      roomId,
      fileId,
      userId,
      displayName: "Sender",
      role: "EDITOR",
    });
    manager.attachConnection(slowReceiver.socket, {
      roomId,
      fileId,
      userId: "550e8400-e29b-41d4-a716-446655440099",
      displayName: "Slow",
      role: "VIEWER",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slowReceiver.close).toHaveBeenCalledWith(1008, expect.stringMatching(/buffer/i));

    await manager.closeAll();
  });

  it("rejects edits that push live document size above maxDocumentChars without corrupting doc", async () => {
    const manager = new CollabManager({
      maxDocumentChars: 10,
    }
  );

    const client1 = createFakeSocket();
    const client2 = createFakeSocket();

    manager.attachConnection(client1.socket, {
      roomId,
      fileId,
      userId,
      displayName: "A",
      role: "EDITOR",
    });
    manager.attachConnection(client2.socket, {
      roomId,
      fileId,
      userId: "550e8400-e29b-41d4-a716-446655440099",
      displayName: "B",
      role: "EDITOR",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));

    const doc1 = new Y.Doc();
    doc1.on("update", (u: Uint8Array) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_SYNC);
      syncProtocol.writeUpdate(enc, u);
      client1.emitMessage(encoding.toUint8Array(enc));
    });

    doc1.getText("content").insert(0, "12345678");
    expect(manager.getLiveContent(fileId)).toBe("12345678");
    expect(client1.close).not.toHaveBeenCalled();

    // Exceeds 10 chars -> rejected & closed with 1009, live doc unchanged
    doc1.getText("content").insert(8, "90123");
    expect(client1.close).toHaveBeenCalledWith(1009, expect.stringMatching(/size limit/i));
    expect(manager.getLiveContent(fileId)).toBe("12345678");

    doc1.destroy();
    await manager.closeAll();
  });
});
