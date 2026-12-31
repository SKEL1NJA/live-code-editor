import type { FastifyInstance } from "fastify";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { MESSAGE_SYNC } from "../src/modules/collab/collab.manager.js";
import { createTestApp, registerUser, resetDatabase } from "./helpers.js";

async function waitForCondition(check: () => boolean | Promise<boolean>, timeoutMs = 3000) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function connectYjsSyncClient(url: string, cookie: string) {
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { cookie } });
    socket.once("open", () => resolve(socket));
    socket.once("unexpected-response", (_req, res) => reject(new Error(`HTTP_${res.statusCode}`)));
    socket.once("error", (err) => reject(err));
  });

  const doc = new Y.Doc();
  const text = doc.getText("content");
  const closePromise = new Promise<void>((resolve) => {
    ws.once("close", () => resolve());
  });

  ws.on("message", (raw: Buffer) => {
    const decoder = decoding.createDecoder(new Uint8Array(raw));
    const messageType = decoding.readVarUint(decoder);
    if (messageType === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, doc, "remote");
      if (encoding.length(encoder) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(encoder));
      }
    }
  });

  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "remote" || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    ws.send(encoding.toUint8Array(encoder));
  });

  const initEncoder = encoding.createEncoder();
  encoding.writeVarUint(initEncoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(initEncoder, doc);
  ws.send(encoding.toUint8Array(initEncoder));

  return {
    ws,
    doc,
    text,
    close: async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      await closePromise;
      doc.destroy();
    },
  };
}

describe("Yjs Persistence & Restart Recovery", () => {
  const openApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (openApps.length > 0) {
      const app = openApps.pop();
      if (app) {
        await app.close();
      }
    }
  });

  async function startApp(collabSaveDebounceMs: number) {
    const app = await createTestApp({ collabSaveDebounceMs });
    openApps.push(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    return { app, wsBaseUrl: address.replace("http://", "ws://") };
  }

  it("hydrates initial REST content, serves live content over REST, persists on debounce, and survives server restart", async () => {
    const { app: app1, wsBaseUrl: wsUrl1 } = await startApp(100);
    await resetDatabase(app1);

    const owner = await registerUser(app1, {
      email: "persist@example.com",
      password: "password123",
      displayName: "PersistOwner",
    });

    const roomRes = await app1.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Persistent Room" },
    });
    const roomId = roomRes.json().room.id as string;

    const fileRes = await app1.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: owner.cookie },
      payload: {
        name: "app.js",
        language: "javascript",
        content: "console.log('start');",
      },
    });
    const fileId = fileRes.json().file.id as string;

    const client1 = await connectYjsSyncClient(
      `${wsUrl1}/ws/rooms/${roomId}/files/${fileId}`,
      owner.cookie
    );

    await waitForCondition(() => client1.text.toString() === "console.log('start');");

    client1.text.insert(client1.text.length, "\nconsole.log('edited');");

    await waitForCondition(async () => {
      const res = await app1.inject({
        method: "GET",
        url: `/api/rooms/${roomId}/files/${fileId}`,
        headers: { cookie: owner.cookie },
      });
      return res.json().file.content === "console.log('start');\nconsole.log('edited');";
    });

    await waitForCondition(async () => {
      const row = await app1.prisma.file.findUnique({ where: { id: fileId } });
      return (
        row?.content === "console.log('start');\nconsole.log('edited');" &&
        row.yjsState !== null &&
        row.yjsState.byteLength > 0
      );
    });

    await client1.close();
    await app1.close();
    openApps.pop();

    const { app: app2, wsBaseUrl: wsUrl2 } = await startApp(100);

    const restAfterRestart = await app2.inject({
      method: "GET",
      url: `/api/rooms/${roomId}/files/${fileId}`,
      headers: { cookie: owner.cookie },
    });
    expect(restAfterRestart.statusCode).toBe(200);
    expect(restAfterRestart.json().file.content).toBe(
      "console.log('start');\nconsole.log('edited');"
    );

    const client2 = await connectYjsSyncClient(
      `${wsUrl2}/ws/rooms/${roomId}/files/${fileId}`,
      owner.cookie
    );
    try {
      await waitForCondition(
        () => client2.text.toString() === "console.log('start');\nconsole.log('edited');"
      );
    } finally {
      await client2.close();
    }
  });

  it("flushes dirty edits during graceful shutdown even before debounce expires", async () => {
    const { app: app1, wsBaseUrl: wsUrl1 } = await startApp(60_000);
    await resetDatabase(app1);

    const owner = await registerUser(app1, {
      email: "shutdown@example.com",
      password: "password123",
      displayName: "ShutdownOwner",
    });

    const roomRes = await app1.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Shutdown Room" },
    });
    const roomId = roomRes.json().room.id as string;

    const fileRes = await app1.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: owner.cookie },
      payload: { name: "main.py", language: "python" },
    });
    const fileId = fileRes.json().file.id as string;

    const client1 = await connectYjsSyncClient(
      `${wsUrl1}/ws/rooms/${roomId}/files/${fileId}`,
      owner.cookie
    );

    client1.text.insert(0, "print('saved_on_shutdown')");

    await waitForCondition(async () => {
      const res = await app1.inject({
        method: "GET",
        url: `/api/rooms/${roomId}/files/${fileId}`,
        headers: { cookie: owner.cookie },
      });
      return res.json().file.content === "print('saved_on_shutdown')";
    });

    await app1.close();
    openApps.pop();
    client1.doc.destroy();

    const { app: app2 } = await startApp(100);
    const persisted = await app2.prisma.file.findUnique({ where: { id: fileId } });
    expect(persisted?.content).toBe("print('saved_on_shutdown')");
    expect(persisted?.yjsState).not.toBeNull();
  });
});
