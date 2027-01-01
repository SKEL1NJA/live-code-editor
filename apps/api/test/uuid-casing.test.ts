import { describe, expect, it, vi } from "vitest";
import { UuidSchema } from "@live-code-editor/shared";
import { CollabManager } from "../src/modules/collab/collab.manager.js";
import type { WebSocket } from "ws";

function createFakeSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const close = vi.fn();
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
  } as unknown as WebSocket;

  return { socket, close, send };
}

describe("UUID casing normalization", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("UuidSchema normalizes uppercase UUIDs to lowercase", () => {
    expect(UuidSchema.parse(roomId.toUpperCase())).toBe(roomId);
  });

  it("CollabManager shares one active doc and matches lookups across UUID casings", async () => {
    const manager = new CollabManager();
    const first = createFakeSocket();
    const second = createFakeSocket();

    manager.attachConnection(first.socket, {
      roomId: roomId.toUpperCase(),
      fileId: fileId.toUpperCase(),
      userId: userId.toUpperCase(),
      displayName: "Alice",
      role: "EDITOR",
    });
    manager.attachConnection(second.socket, {
      roomId: roomId.toLowerCase(),
      fileId: fileId.toLowerCase(),
      userId: userId.toLowerCase(),
      displayName: "Bob",
      role: "EDITOR",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(manager.getActiveDocCount()).toBe(1);
    expect(manager.getLiveContent(fileId.toLowerCase())).toBe("");
    expect(manager.getLiveContent(fileId.toUpperCase())).toBe("");

    manager.revokeRoomMember(roomId.toLowerCase(), userId.toLowerCase());
    expect(first.close).toHaveBeenCalledWith(4403, "Membership revoked");

    await manager.closeAll();
  });

  it("CollabManager closes file connections across UUID casings", async () => {
    const manager = new CollabManager();
    const client = createFakeSocket();

    manager.attachConnection(client.socket, {
      roomId: roomId.toUpperCase(),
      fileId: fileId.toUpperCase(),
      userId: userId.toUpperCase(),
      displayName: "Alice",
      role: "EDITOR",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    manager.closeFileConnections(fileId.toLowerCase());
    expect(client.close).toHaveBeenCalledWith(4404, "File deleted");

    await manager.closeAll();
  });
});
