import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { CollabManager, MESSAGE_SYNC } from "../src/modules/collab/collab.manager.js";
import type { CollabPersistence } from "../src/modules/collab/collab.persistence.js";

function createFakeSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const close = vi.fn(() => {
    socket.readyState = 3;
    for (const fn of listeners.get("close") ?? []) {
      fn();
    }
  });
  const send = vi.fn();

  const socket = {
    OPEN: 1,
    readyState: 1,
    close,
    send,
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
    emitClose: () => {
      socket.readyState = 3;
      for (const fn of listeners.get("close") ?? []) {
        fn();
      }
    },
  };

  return {
    socket: socket as unknown as WebSocket,
    close,
    send,
    emitMessage: socket.emitMessage,
    emitClose: socket.emitClose,
  };
}

function encodeTextEdit(textToInsert: string): Uint8Array {
  const clientDoc = new Y.Doc();
  let capturedUpdate: Uint8Array | null = null;
  clientDoc.on("update", (u: Uint8Array) => {
    capturedUpdate = u;
  });
  clientDoc.getText("content").insert(0, textToInsert);
  clientDoc.destroy();

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, capturedUpdate!);
  return encoding.toUint8Array(encoder);
}

describe("CollabManager save failure resilience (Finding 5)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("retries failed debounced saves without unhandled rejections or lost edits", async () => {
    const savedContents: string[] = [];
    let attempts = 0;

    const persistence: CollabPersistence = {
      loadFileState: vi.fn(async () => ({ content: "", yjsState: null })),
      saveFileState: vi.fn(async (_id, content) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Transient database outage");
        }
        savedContents.push(content);
      }),
    };

    const onError = vi.fn();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const manager = new CollabManager({
      persistence,
      saveDebounceMs: 25,
      onError,
    });

    try {
      const client = createFakeSocket();
      manager.attachConnection(client.socket, {
        roomId,
        fileId,
        userId,
        displayName: "Alice",
        role: "EDITOR",
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      client.emitMessage(encodeTextEdit("hello after retry"));

      await new Promise((resolve) => setTimeout(resolve, 160));

      expect(unhandled).toEqual([]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(savedContents).toContain("hello after retry");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await manager.closeAll();
    }
  });

  it("retains dirty doc on disconnect when save fails until retry succeeds", async () => {
    const savedContents: string[] = [];
    let attempts = 0;

    const persistence: CollabPersistence = {
      loadFileState: vi.fn(async () => ({ content: "", yjsState: null })),
      saveFileState: vi.fn(async (_id, content) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("DB down during disconnect");
        }
        savedContents.push(content);
      }),
    };

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const manager = new CollabManager({
      persistence,
      saveDebounceMs: 30,
      onError: () => {},
    });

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
      client.emitMessage(encodeTextEdit("saved after disconnect"));
      client.emitClose();

      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(manager.getActiveDocCount()).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(unhandled).toEqual([]);
      expect(savedContents).toEqual(["saved after disconnect"]);
      expect(manager.getActiveDocCount()).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await manager.closeAll();
    }
  });
});
