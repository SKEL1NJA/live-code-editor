import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { CollabManager, MESSAGE_SYNC } from "../src/modules/collab/collab.manager.js";

function createFakeSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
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
    socket: socket as unknown as WebSocket,
    close: socket.close,
    send: socket.send,
    emitMessage: socket.emitMessage,
  };
}

function encodeTextInsert(text: string): Uint8Array {
  const doc = new Y.Doc();
  let update: Uint8Array | null = null;
  doc.on("update", (u: Uint8Array) => {
    update = u;
  });
  doc.getText("content").insert(0, text);
  doc.destroy();

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update!);
  return encoding.toUint8Array(encoder);
}

describe("CollabManager permission changes during async WebSocket init (Finding 11)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("revokes a pending connection removed while document hydration is in flight", async () => {
    let resolveLoad!: (val: { content: string; yjsState: null }) => void;
    const manager = new CollabManager({
      persistence: {
        loadFileState: () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
        saveFileState: async () => {},
      },
    });

    const client = createFakeSocket();
    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "RemovedEditor",
      role: "EDITOR",
    });

    client.emitMessage(encodeTextInsert("unauthorized edit"));

    manager.revokeRoomMember(roomId, userId);
    expect(client.close).toHaveBeenCalledWith(4403, "Membership revoked");

    resolveLoad({ content: "clean", yjsState: null });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(manager.getLiveContent(fileId)).not.toBe("unauthorized editclean");
    await manager.closeAll();
  });

  it("applies role downgrade to a pending connection before replaying buffered messages", async () => {
    let resolveLoad!: (val: { content: string; yjsState: null }) => void;
    const manager = new CollabManager({
      persistence: {
        loadFileState: () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
        saveFileState: async () => {},
      },
    });

    const client = createFakeSocket();
    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "DowngradedEditor",
      role: "EDITOR",
    });

    client.emitMessage(encodeTextInsert("should_be_dropped"));

    manager.updateRoomMemberRole(roomId, userId, "VIEWER");

    resolveLoad({ content: "original", yjsState: null });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(client.close).not.toHaveBeenCalled();
    expect(manager.getLiveContent(fileId)).toBe("original");

    await manager.closeAll();
  });

  it("re-verifies current permissions during attach to catch pre-attach changes", async () => {
    const verifyAccess = vi.fn(async () => ({
      status: "ok" as const,
      role: "VIEWER" as const,
    }));

    const manager = new CollabManager({
      verifyAccess,
    });

    const client = createFakeSocket();
    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "StaleEditor",
      role: "EDITOR",
    });

    client.emitMessage(encodeTextInsert("stale_write"));
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(verifyAccess).toHaveBeenCalledTimes(1);
    expect(manager.getLiveContent(fileId)).toBe("");

    await manager.closeAll();
  });
});
