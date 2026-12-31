import type { FastifyInstance } from "fastify";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { MESSAGE_AWARENESS, MESSAGE_SYNC } from "../src/modules/collab/collab.manager.js";
import { createTestApp, registerUser, resetDatabase } from "./helpers.js";

interface TestYjsClient {
  ws: WebSocket;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  text: Y.Text;
  closePromise: Promise<{ code: number; reason: string }>;
  close: () => Promise<void>;
}

async function waitForCondition(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function connectRawWs(url: string, cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, cookie ? { headers: { cookie } } : undefined);
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_req, res) => {
      reject(new Error(`HTTP_${res.statusCode}`));
    });
    ws.once("error", (err) => reject(err));
  });
}

async function connectYjsClient(url: string, cookie: string): Promise<TestYjsClient> {
  const ws = await connectRawWs(url, cookie);
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const text = doc.getText("content");

  const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once("close", (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString() });
    });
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
    } else if (messageType === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(
        awareness,
        decoding.readVarUint8Array(decoder),
        "remote"
      );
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
      if (origin === "remote" || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const changed = [...added, ...updated, ...removed];
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(awareness, changed)
      );
      ws.send(encoding.toUint8Array(encoder));
    }
  );

  const initEncoder = encoding.createEncoder();
  encoding.writeVarUint(initEncoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(initEncoder, doc);
  ws.send(encoding.toUint8Array(initEncoder));

  return {
    ws,
    doc,
    awareness,
    text,
    closePromise,
    close: async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      await closePromise;
      awareness.destroy();
      doc.destroy();
    },
  };
}

describe("Yjs WebSocket Sync & Permissions", () => {
  let app: FastifyInstance;
  let wsBaseUrl: string;

  beforeAll(async () => {
    app = await createTestApp();
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    wsBaseUrl = address.replace("http://", "ws://");
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  async function setupRoomAndFile() {
    const owner = await registerUser(app, {
      email: "owner@example.com",
      password: "password123",
      displayName: "Owner",
    });
    const editor = await registerUser(app, {
      email: "editor@example.com",
      password: "password123",
      displayName: "Editor",
    });
    const viewer = await registerUser(app, {
      email: "viewer@example.com",
      password: "password123",
      displayName: "Viewer",
    });
    const outsider = await registerUser(app, {
      email: "outsider@example.com",
      password: "password123",
      displayName: "Outsider",
    });

    const roomRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Collab Room" },
    });
    const roomId = roomRes.json().room.id as string;

    await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: editor.user.email, role: "EDITOR" },
    });
    await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: viewer.user.email, role: "VIEWER" },
    });

    const fileRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: owner.cookie },
      payload: { name: "solution.py", language: "python" },
    });
    const fileId = fileRes.json().file.id as string;

    return { owner, editor, viewer, outsider, roomId, fileId };
  }

  it("rejects unauthenticated, forged, outsider, and invalid WebSocket handshakes", async () => {
    const { owner, outsider, roomId, fileId } = await setupRoomAndFile();
    const wsUrl = `${wsBaseUrl}/ws/rooms/${roomId}/files/${fileId}`;

    await expect(connectRawWs(wsUrl)).rejects.toThrow("HTTP_401");
    await expect(connectRawWs(wsUrl, "session=forged-token")).rejects.toThrow("HTTP_401");
    await expect(connectRawWs(wsUrl, outsider.cookie)).rejects.toThrow("HTTP_403");

    const missingFileUrl = `${wsBaseUrl}/ws/rooms/${roomId}/files/00000000-0000-4000-8000-000000000000`;
    await expect(connectRawWs(missingFileUrl, owner.cookie)).rejects.toThrow("HTTP_404");

    const badParamUrl = `${wsBaseUrl}/ws/rooms/not-a-uuid/files/${fileId}`;
    await expect(connectRawWs(badParamUrl, owner.cookie)).rejects.toThrow("HTTP_400");
  });

  it("syncs concurrent edits, broadcasts authenticated viewer presence, and blocks malicious viewer writes", async () => {
    const { owner, editor, viewer, roomId, fileId } = await setupRoomAndFile();
    const wsUrl = `${wsBaseUrl}/ws/rooms/${roomId}/files/${fileId}`;

    const ownerClient = await connectYjsClient(wsUrl, owner.cookie);
    const editorClient = await connectYjsClient(wsUrl, editor.cookie);
    const viewerClient = await connectYjsClient(wsUrl, viewer.cookie);

    try {
      ownerClient.text.insert(0, "print('hello')");
      await waitForCondition(() => editorClient.text.toString() === "print('hello')");
      await waitForCondition(() => viewerClient.text.toString() === "print('hello')");

      ownerClient.text.insert(0, "# header\n");
      editorClient.text.insert(editorClient.text.length, "\n# footer");

      await waitForCondition(
        () =>
          ownerClient.text.toString() === editorClient.text.toString() &&
          ownerClient.text.toString().includes("# header") &&
          ownerClient.text.toString().includes("# footer")
      );
      await waitForCondition(() => viewerClient.text.toString() === ownerClient.text.toString());

      const expectedText = ownerClient.text.toString();

      viewerClient.awareness.setLocalState({
        cursor: { line: 1, ch: 0 },
        user: { id: "spoofed", displayName: "FakeAdmin", role: "OWNER" },
      });

      await waitForCondition(() => {
        const states = Array.from(ownerClient.awareness.getStates().values());
        return states.some(
          (s) =>
            s?.user?.id === viewer.user.id &&
            s?.user?.displayName === "Viewer" &&
            s?.user?.role === "VIEWER"
        );
      });

      const forgedDoc = new Y.Doc();
      forgedDoc.getText("content").insert(0, "HACKED_BY_VIEWER");
      const forgedUpdate = Y.encodeStateAsUpdate(forgedDoc);

      const updateEncoder = encoding.createEncoder();
      encoding.writeVarUint(updateEncoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(updateEncoder, forgedUpdate);
      viewerClient.ws.send(encoding.toUint8Array(updateEncoder));

      const step2Encoder = encoding.createEncoder();
      encoding.writeVarUint(step2Encoder, MESSAGE_SYNC);
      syncProtocol.writeSyncStep2(step2Encoder, forgedDoc);
      viewerClient.ws.send(encoding.toUint8Array(step2Encoder));
      forgedDoc.destroy();

      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(ownerClient.text.toString()).toBe(expectedText);
      expect(editorClient.text.toString()).toBe(expectedText);

      await viewerClient.close();

      await waitForCondition(() => {
        const states = Array.from(ownerClient.awareness.getStates().values());
        return !states.some((s) => s?.user?.id === viewer.user.id);
      });
    } finally {
      await ownerClient.close();
      await editorClient.close();
      await viewerClient.close();
    }
  });

  it("enforces live role downgrade, member removal, and file deletion on open sockets", async () => {
    const { owner, editor, roomId, fileId } = await setupRoomAndFile();
    const wsUrl = `${wsBaseUrl}/ws/rooms/${roomId}/files/${fileId}`;

    const ownerClient = await connectYjsClient(wsUrl, owner.cookie);
    const editorClient = await connectYjsClient(wsUrl, editor.cookie);

    try {
      editorClient.text.insert(0, "initial");
      await waitForCondition(() => ownerClient.text.toString() === "initial");

      const downgradeRes = await app.inject({
        method: "PATCH",
        url: `/api/rooms/${roomId}/members/${editor.user.id}`,
        headers: { cookie: owner.cookie },
        payload: { role: "VIEWER" },
      });
      expect(downgradeRes.statusCode).toBe(200);

      editorClient.text.insert(editorClient.text.length, "_blocked_after_downgrade");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(ownerClient.text.toString()).toBe("initial");

      const removeRes = await app.inject({
        method: "DELETE",
        url: `/api/rooms/${roomId}/members/${editor.user.id}`,
        headers: { cookie: owner.cookie },
      });
      expect(removeRes.statusCode).toBe(204);

      const editorClose = await editorClient.closePromise;
      expect(editorClose.code).toBe(4403);

      const deleteFileRes = await app.inject({
        method: "DELETE",
        url: `/api/rooms/${roomId}/files/${fileId}`,
        headers: { cookie: owner.cookie },
      });
      expect(deleteFileRes.statusCode).toBe(204);

      const ownerClose = await ownerClient.closePromise;
      expect(ownerClose.code).toBe(4404);
    } finally {
      await ownerClient.close();
      await editorClient.close();
    }
  });
});
