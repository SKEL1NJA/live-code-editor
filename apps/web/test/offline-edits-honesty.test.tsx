import * as lib0Encoding from "lib0/encoding";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { App } from "../src/App";
import { CollabClient } from "../src/lib/collab-client";

vi.mock("../src/features/editor/CodeEditor", () => {
  const MockEditor = () => <div data-testid="code-editor" />;
  return {
    CodeEditor: MockEditor,
    default: MockEditor,
  };
});

class ControlledSocket {
  static instances: ControlledSocket[] = [];

  binaryType = "blob";
  readyState = 0;
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: Uint8Array }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    ControlledSocket.instances.push(this);
  }

  send(data: Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  openAndSync(initialContent = "print(1)") {
    this.readyState = 1;
    this.onopen?.();
    const serverDoc = new Y.Doc();
    serverDoc.getText("content").insert(0, initialContent);
    const enc = lib0Encoding.createEncoder();
    lib0Encoding.writeVarUint(enc, 0);
    syncProtocol.writeSyncStep2(enc, serverDoc);
    this.onmessage?.({ data: lib0Encoding.toUint8Array(enc) });
    serverDoc.destroy();
  }

  dropConnection(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  createdAt: "2026-12-31T00:00:00.000Z",
};
const ROOM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_1 = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  name: "main.py",
  language: "python",
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
};
const FILE_2 = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  name: "helper.py",
  language: "python",
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
};

describe("Offline edits honesty & unsynced edit guards (Finding 12)", () => {
  beforeEach(() => {
    ControlledSocket.instances = [];
    vi.stubGlobal("WebSocket", ControlledSocket);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.pushState({}, "", "/");
  });

  it("tracks hasUnsyncedChanges while disconnected and clears it once re-synced", () => {
    const client = new CollabClient({
      url: "ws://test/ws/rooms/r/files/f",
      selfUserId: USER.id,
      checkAccess: async () => "ok",
      createSocket: (url) => new ControlledSocket(url) as unknown as WebSocket,
      baseDelayMs: 60_000,
    });

    client.connect();
    const firstSocket = ControlledSocket.instances[0]!;
    firstSocket.openAndSync("hello");

    expect(client.getSnapshot().hasUnsyncedChanges).toBe(false);

    firstSocket.dropConnection();
    client.text.insert(5, " world");
    expect(client.getSnapshot().hasUnsyncedChanges).toBe(true);

    client.retryNow();
    const secondSocket = ControlledSocket.instances[1]!;
    secondSocket.openAndSync("hello world");

    expect(client.getSnapshot().hasUnsyncedChanges).toBe(false);
    client.destroy();
  });

  it("shows honest in-memory warning on disconnect", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/me")) {
        return new Response(JSON.stringify({ user: USER }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith(`/api/rooms/${ROOM_ID}`)) {
        return new Response(
          JSON.stringify({
            room: {
              id: ROOM_ID,
              name: "Test Room",
              ownerId: USER.id,
              role: "OWNER",
              createdAt: FILE_1.createdAt,
              updatedAt: FILE_1.updatedAt,
              members: [
                {
                  userId: USER.id,
                  email: USER.email,
                  displayName: USER.displayName,
                  role: "OWNER",
                  joinedAt: FILE_1.createdAt,
                },
              ],
              files: [FILE_1, FILE_2],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ file: { ...FILE_1, content: "print(1)" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    window.history.pushState({}, "", `/rooms/${ROOM_ID}/files/${FILE_1.id}`);
    render(<App />);

    await screen.findByText(/connecting to the live session/i);
    const ws = ControlledSocket.instances[0]!;
    act(() => {
      ws.openAndSync("print(1)");
    });

    await screen.findByTestId("code-editor");

    act(() => {
      ws.dropConnection(1006);
    });

    const banner = await screen.findByText(/connection lost/i);
    expect(banner.textContent).not.toMatch(/kept on this device/i);
    expect(banner.textContent).toMatch(/lost if you switch files, refresh, or close/i);
  });
});
