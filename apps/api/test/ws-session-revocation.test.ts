import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { CollabManager } from "../src/modules/collab/collab.manager.js";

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

describe("WebSocket session revocation and expiry", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";
  const userId = "550e8400-e29b-41d4-a716-446655440003";

  it("closes only the WebSocket connections belonging to a revoked session", async () => {
    const manager = new CollabManager();
    const sessionA = createFakeSocket();
    const sessionB = createFakeSocket();

    manager.attachConnection(sessionA.socket, {
      roomId,
      fileId,
      userId,
      displayName: "Alice",
      role: "EDITOR",
      sessionId: "hash-session-a",
      sessionExpiresAt: new Date(Date.now() + 60_000),
    });
    manager.attachConnection(sessionB.socket, {
      roomId,
      fileId,
      userId,
      displayName: "Alice",
      role: "EDITOR",
      sessionId: "hash-session-b",
      sessionExpiresAt: new Date(Date.now() + 60_000),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    manager.revokeSession("hash-session-a");

    expect(sessionA.close).toHaveBeenCalledWith(4401, "Session revoked");
    expect(sessionB.close).not.toHaveBeenCalled();

    await manager.closeAll();
  });

  it("closes a WebSocket when its session expires", async () => {
    const manager = new CollabManager();
    const client = createFakeSocket();

    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "Alice",
      role: "EDITOR",
      sessionId: "hash-expiring",
      sessionExpiresAt: new Date(Date.now() + 40),
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(client.close).toHaveBeenCalledWith(4401, "Session expired");

    await manager.closeAll();
  });

  it("immediately rejects an already-expired session", async () => {
    const manager = new CollabManager();
    const client = createFakeSocket();

    manager.attachConnection(client.socket, {
      roomId,
      fileId,
      userId,
      displayName: "Alice",
      role: "EDITOR",
      sessionId: "hash-expired",
      sessionExpiresAt: new Date(Date.now() - 1000),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(client.close).toHaveBeenCalledWith(4401, "Session expired");

    await manager.closeAll();
  });
});
