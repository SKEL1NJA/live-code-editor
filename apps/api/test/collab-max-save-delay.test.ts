import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { CollabManager, MESSAGE_SYNC } from "../src/modules/collab/collab.manager.js";
import type { CollabPersistence } from "../src/modules/collab/collab.persistence.js";

function createFakeSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    OPEN: 1,
    readyState: 1,
    close: vi.fn(),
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
    socket: socket as unknown as WebSocket,
    emitMessage: socket.emitMessage,
  };
}

describe("CollabManager bounded save interval under continuous editing (Finding 6)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("persists periodically during continuous edits faster than saveDebounceMs", async () => {
    const savedSnapshots: string[] = [];
    const persistence: CollabPersistence = {
      loadFileState: vi.fn(async () => ({ content: "", yjsState: null })),
      saveFileState: vi.fn(async (_id, content) => {
        savedSnapshots.push(content);
      }),
    };

    const manager = new CollabManager({
      persistence,
      saveDebounceMs: 80,
      maxSaveDelayMs: 120,
    });

    const clientDoc = new Y.Doc();
    try {
      const client = createFakeSocket();
      manager.attachConnection(client.socket, {
        roomId,
        fileId,
        userId,
        displayName: "Alice",
        role: "EDITOR",
      });

      await new Promise((resolve) => setTimeout(resolve, 15));

      clientDoc.on("update", (update: Uint8Array) => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        client.emitMessage(encoding.toUint8Array(encoder));
      });

      for (let i = 0; i < 10; i += 1) {
        clientDoc.getText("content").insert(clientDoc.getText("content").length, "x");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      // Still mid-stream (never paused >= 80ms), yet at least one save must have flushed
      expect(savedSnapshots.length).toBeGreaterThanOrEqual(1);
    } finally {
      clientDoc.destroy();
      await manager.closeAll();
    }
  });
});
