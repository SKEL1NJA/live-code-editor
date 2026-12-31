import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { colorForUser } from "../src/lib/collab-colors";
import { CollabClient, type AccessCheckResult } from "../src/lib/collab-client";

class FakeSocket {
  static instances: FakeSocket[] = [];

  readyState = 0;
  binaryType = "blob";
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: Uint8Array }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(data: Uint8Array) {
    this.onmessage?.({ data });
  }

  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function createClient(access: AccessCheckResult = "ok") {
  const client = new CollabClient({
    url: "ws://test/ws/rooms/r/files/f",
    selfUserId: "self-user",
    checkAccess: async () => access,
    createSocket: (url) => new FakeSocket(url) as unknown as WebSocket,
    baseDelayMs: 1000,
    maxDelayMs: 4000,
  });
  client.connect();
  return client;
}

function lastSocket(): FakeSocket {
  const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
  if (!socket) {
    throw new Error("No socket created");
  }
  return socket;
}

function messageKinds(data: Uint8Array): [number, number] {
  const decoder = decoding.createDecoder(data);
  return [decoding.readVarUint(decoder), decoding.readVarUint(decoder)];
}

describe("CollabClient", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts connecting, sends sync step 1 on open, and marks synced after step 2", () => {
    const client = createClient();
    expect(client.getSnapshot().status).toBe("connecting");

    const socket = lastSocket();
    socket.open();
    expect(client.getSnapshot().status).toBe("connected");
    expect(socket.sent.length).toBeGreaterThan(0);
    expect(messageKinds(socket.sent[0] as Uint8Array)).toEqual([0, 0]);
    expect(client.getSnapshot().hasSynced).toBe(false);

    const serverDoc = new Y.Doc();
    serverDoc.getText("content").insert(0, "hello");
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeSyncStep2(encoder, serverDoc);
    socket.receive(encoding.toUint8Array(encoder));

    expect(client.text.toString()).toBe("hello");
    expect(client.getSnapshot().hasSynced).toBe(true);
    client.destroy();
  });

  it("sends local edits to the server as sync updates", () => {
    const client = createClient();
    const socket = lastSocket();
    socket.open();
    const before = socket.sent.length;

    client.text.insert(0, "x");

    const edits = socket.sent.slice(before).map(messageKinds);
    expect(edits).toContainEqual([0, syncProtocol.messageYjsUpdate]);
    client.destroy();
  });

  it("stops reconnecting when the server closes with 4403 (revoked)", async () => {
    const client = createClient();
    const socket = lastSocket();
    socket.open();

    socket.serverClose(4403);
    await vi.advanceTimersByTimeAsync(20000);

    expect(client.getSnapshot()).toMatchObject({ status: "closed", closeReason: "revoked" });
    expect(FakeSocket.instances).toHaveLength(1);
    client.destroy();
  });

  it("reports a deleted file for close code 4404", () => {
    const client = createClient();
    const socket = lastSocket();
    socket.open();
    socket.serverClose(4404);
    expect(client.getSnapshot()).toMatchObject({ status: "closed", closeReason: "deleted" });
    client.destroy();
  });

  it("reconnects with backoff after an abnormal close", async () => {
    const client = createClient("ok");
    lastSocket().open();

    lastSocket().serverClose(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot()).toMatchObject({ status: "reconnecting", attempt: 1 });
    expect(FakeSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(2);

    lastSocket().serverClose(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getSnapshot().attempt).toBe(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(3);

    lastSocket().open();
    expect(client.getSnapshot()).toMatchObject({ status: "connected", attempt: 0 });
    client.destroy();
  });

  it("gives up when the access check shows membership was removed", async () => {
    const client = createClient("forbidden");
    lastSocket().open();
    lastSocket().serverClose(1006);
    await vi.advanceTimersByTimeAsync(20000);

    expect(client.getSnapshot()).toMatchObject({ status: "closed", closeReason: "revoked" });
    expect(FakeSocket.instances).toHaveLength(1);
    client.destroy();
  });

  it("retryNow reconnects immediately while waiting", async () => {
    const client = createClient("ok");
    lastSocket().open();
    lastSocket().serverClose(1006);
    await vi.advanceTimersByTimeAsync(0);

    client.retryNow();
    expect(FakeSocket.instances).toHaveLength(2);
    client.destroy();
  });

  it("adds names and colors to remote presence and removes it on disconnect", async () => {
    const client = createClient("ok");
    const socket = lastSocket();
    socket.open();

    const remote = new awarenessProtocol.Awareness(new Y.Doc());
    remote.setLocalState({
      user: { id: "grace-id", displayName: "Grace Hopper", role: "EDITOR" },
      cursor: null,
    });
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(remote, [remote.clientID])
    );
    socket.receive(encoding.toUint8Array(encoder));

    const state = client.awareness.getStates().get(remote.clientID);
    const palette = colorForUser("grace-id");
    expect(state?.user).toMatchObject({
      name: "Grace Hopper",
      color: palette.color,
      colorLight: palette.light,
    });
    expect(client.getSnapshot().presence).toEqual([
      { userId: "grace-id", name: "Grace Hopper", role: "EDITOR", color: palette.color },
    ]);

    socket.serverClose(1006);
    expect(client.getSnapshot().presence).toEqual([]);
    expect(client.awareness.getStates().has(remote.clientID)).toBe(false);

    remote.destroy();
    client.destroy();
  });

  it("does not list the current user as another person", () => {
    const client = createClient();
    const socket = lastSocket();
    socket.open();

    const sameUserOtherTab = new awarenessProtocol.Awareness(new Y.Doc());
    sameUserOtherTab.setLocalState({
      user: { id: "self-user", displayName: "Me", role: "OWNER" },
    });
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(sameUserOtherTab, [sameUserOtherTab.clientID])
    );
    socket.receive(encoding.toUint8Array(encoder));

    expect(client.getSnapshot().presence).toEqual([]);
    sameUserOtherTab.destroy();
    client.destroy();
  });
});
