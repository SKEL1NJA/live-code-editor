import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

vi.mock("../src/features/editor/CodeEditor", () => {
  const MockEditor = () => <div data-testid="code-editor" />;
  return {
    CodeEditor: MockEditor,
    default: MockEditor,
  };
});

class StubWebSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send() {}
  close() {}
}

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  createdAt: "2026-12-31T00:00:00.000Z",
};
const ROOM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SECOND_FILE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const STAMP = "2026-12-31T00:00:00.000Z";

const FILE = {
  id: FILE_ID,
  name: "main.py",
  language: "python",
  createdAt: STAMP,
  updatedAt: STAMP,
};

const SECOND_FILE = {
  id: SECOND_FILE_ID,
  name: "helper.cpp",
  language: "cpp",
  createdAt: STAMP,
  updatedAt: STAMP,
};

function roomDetail(role: "OWNER" | "EDITOR" | "VIEWER", files: unknown[] = [FILE]) {
  return {
    room: {
      id: ROOM_ID,
      name: "Algorithms Room",
      ownerId: USER.id,
      role,
      createdAt: STAMP,
      updatedAt: STAMP,
      members: [
        {
          userId: USER.id,
          email: USER.email,
          displayName: USER.displayName,
          role,
          joinedAt: STAMP,
        },
      ],
      files,
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Handler = (init?: RequestInit) => Response;

function mockApi(handlers: Record<string, Handler>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const key = `${init?.method ?? "GET"} ${String(input)}`;
    const handler = handlers[key];
    if (!handler) {
      return jsonResponse(404, {
        error: { code: "NOT_MOCKED", message: `No mock for ${key}` },
      });
    }
    return handler(init);
  });
}

const fileUrl = `/rooms/${ROOM_ID}/files/${FILE_ID}`;

describe("RoomWorkspace", () => {
  beforeEach(() => {
    vi.stubGlobal("WebSocket", StubWebSocket);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    window.history.pushState({}, "", "/");
  });

  it("shows the empty state with a create button for editors", async () => {
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER", [])),
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: /no files yet/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create file/i })).toBeInTheDocument();
  });

  it("explains the empty state to viewers without a create button", async () => {
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("VIEWER", [])),
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);

    expect(await screen.findByText(/ask an editor in this room/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /create file/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /new file/i })
    ).not.toBeInTheDocument();
  });

  it("shows an error with retry when the room cannot be loaded", async () => {
    const user = userEvent.setup();
    let calls = 0;
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => {
        calls += 1;
        return calls === 1
          ? jsonResponse(500, {
              error: {
                code: "INTERNAL_SERVER_ERROR",
                message: "Database unavailable",
              },
            })
          : jsonResponse(200, roomDetail("OWNER", []));
      },
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);

    expect(await screen.findByText(/database unavailable/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^retry$/i }));
    expect(
      await screen.findByRole("heading", { name: /no files yet/i })
    ).toBeInTheDocument();
  });

  it("does not offer retry when access to the room is forbidden", async () => {
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () =>
        jsonResponse(403, {
          error: {
            code: "FORBIDDEN",
            message: "You do not have access to this room",
          },
        }),
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);

    expect(
      await screen.findByText(/you do not have access to this room/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
  });

  it("opens the first file in the split layout and shows connecting state before sync", async () => {
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER")),
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);

    expect(
      await screen.findByText(/connecting to the live session/i)
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe(fileUrl);
    expect(screen.getByLabelText(/program input/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^output$/i })).toBeInTheDocument();
    expect(screen.queryByTestId("code-editor")).not.toBeInTheDocument();
  });

  it("switches files via the searchable top-left file selector", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () =>
        jsonResponse(200, roomDetail("OWNER", [FILE, SECOND_FILE])),
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);

    const switcher = await screen.findByRole("button", { name: /select file/i });
    expect(switcher).toHaveTextContent("main.py");

    await user.click(switcher);
    await user.type(screen.getByPlaceholderText(/type to search/i), "cpp");
    await user.click(screen.getByRole("option", { name: /helper\.cpp/i }));

    await waitFor(() =>
      expect(window.location.pathname).toBe(
        `/rooms/${ROOM_ID}/files/${SECOND_FILE_ID}`
      )
    );
  });

  it("runs code and shows stdout, exit code, and duration", async () => {
    const user = userEvent.setup();
    let executeBody: unknown = null;
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("EDITOR")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/execute`]: (init) => {
        executeBody = JSON.parse(String(init?.body));
        return jsonResponse(200, {
          stdout: "Hello, world!\n",
          stderr: "",
          exitCode: 0,
          timedOut: false,
          durationMs: 142,
        });
      },
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);

    await user.click(await screen.findByRole("button", { name: /^run$/i }));

    expect(await screen.findByText("Hello, world!")).toBeInTheDocument();
    expect(screen.getByText("Exit 0")).toBeInTheDocument();
    expect(screen.getByText("142 ms")).toBeInTheDocument();
    expect(executeBody).toEqual({});
  });

  it("sends stdin directly from the always-visible input box and shows stderr", async () => {
    const user = userEvent.setup();
    let executeBody: unknown = null;
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/execute`]: (init) => {
        executeBody = JSON.parse(String(init?.body));
        return jsonResponse(200, {
          stdout: "",
          stderr: "NameError: boom",
          exitCode: 1,
          timedOut: false,
          durationMs: 30,
        });
      },
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);
    await screen.findByRole("button", { name: /^run$/i });

    await user.type(screen.getByLabelText(/program input/i), "42");
    await user.click(screen.getByRole("button", { name: /^run$/i }));

    expect(await screen.findByText("NameError: boom")).toBeInTheDocument();
    expect(screen.getByText("Exit 1")).toBeInTheDocument();
    expect(executeBody).toEqual({ stdin: "42" });
  });

  it("shows a friendly message when the run is rate limited", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/execute`]: () =>
        jsonResponse(429, {
          error: {
            code: "RATE_LIMITED",
            message: "Too many execution requests, try again shortly",
          },
        }),
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /^run$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /running code too often/i
    );
  });

  it("points at Docker when the sandbox fails with a server error", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/execute`]: () =>
        jsonResponse(500, {
          error: {
            code: "INTERNAL_SERVER_ERROR",
            message: "Internal server error",
          },
        }),
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /^run$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/docker is running/i);
  });

  it("makes the editor read-only and disables Run for viewers", async () => {
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("VIEWER")),
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);

    const run = await screen.findByRole("button", { name: /^run$/i });
    const review = screen.getByRole("button", { name: /^review$/i });
    expect(run).toBeDisabled();
    expect(review).toBeDisabled();
    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /new file/i })
    ).not.toBeInTheDocument();
  });

  it("requests an AI code review, renders sorted line-linked comments, and supports clearing and tab switching", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("EDITOR")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/review`]: () =>
        jsonResponse(200, {
          summary: "Found two issues in main.py.",
          comments: [
            {
              line: 8,
              severity: "warning",
              category: "logic",
              message: "Loop may skip the final item.",
              suggestion: "Include the final index.",
            },
            {
              line: 2,
              severity: "error",
              category: "security",
              message: "SQL query uses string interpolation.",
              suggestion: "Use parameterized placeholders.",
            },
          ],
          model: "gemini-flash-lite-latest",
          durationMs: 412,
        }),
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);

    await user.click(await screen.findByRole("button", { name: /^review$/i }));

    expect(
      await screen.findByRole("heading", { name: /^ai review$/i })
    ).toBeInTheDocument();
    expect(screen.getByText("Found two issues in main.py.")).toBeInTheDocument();
    expect(screen.getByText("2 issues")).toBeInTheDocument();
    expect(screen.getByText("412 ms")).toBeInTheDocument();
    expect(screen.getByText("gemini-flash-lite-latest")).toBeInTheDocument();

    const list = screen.getByRole("list", { name: /review comments/i });
    const lineButtons = within(list).getAllByRole("button", { name: /^line \d+$/i });
    expect(lineButtons.map((b) => b.textContent)).toEqual(["Line 2", "Line 8"]);
    expect(
      within(list).getByText("SQL query uses string interpolation.")
    ).toBeInTheDocument();
    expect(
      within(list).getByText("Use parameterized placeholders.")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^output$/i }));
    expect(screen.getByRole("heading", { name: /^output$/i })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /ai review/i }));
    await user.click(screen.getByRole("button", { name: /^clear$/i }));
    expect(
      screen.getByText(/press review to analyze this file/i)
    ).toBeInTheDocument();
  });

  it("shows clear error messages when AI review is rate-limited, unconfigured, or times out", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER")),
      [`POST /api/rooms/${ROOM_ID}/files/${FILE_ID}/review`]: () => {
        attempt += 1;
        if (attempt === 1) {
          return jsonResponse(429, {
            error: {
              code: "RATE_LIMITED",
              message: "Too many code review requests",
            },
          });
        }
        if (attempt === 2) {
          return jsonResponse(503, {
            error: {
              code: "REVIEW_UNAVAILABLE",
              message: "AI code review is not configured on this server.",
            },
          });
        }
        return jsonResponse(504, {
          error: {
            code: "REVIEW_TIMEOUT",
            message: "AI code review timed out.",
          },
        });
      },
    });
    window.history.pushState({}, "", fileUrl);

    render(<App />);
    const reviewBtn = await screen.findByRole("button", { name: /^review$/i });

    await user.click(reviewBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /requesting code reviews too often/i
    );

    await user.click(reviewBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/GEMINI_API_KEY/i);

    await user.click(reviewBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/timed out/i);
  });

  it("creates a file and opens it in the split workspace", async () => {
    const user = userEvent.setup();
    let createBody: unknown = null;
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER", [])),
      [`POST /api/rooms/${ROOM_ID}/files`]: (init) => {
        createBody = JSON.parse(String(init?.body));
        return jsonResponse(201, {
          file: {
            ...FILE,
            roomId: ROOM_ID,
            name: "solution.js",
            language: "javascript",
            content: "",
          },
        });
      },
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /new file/i }));

    const dialog = screen.getByRole("dialog", { name: /new file/i });
    await user.click(
      within(dialog).getByRole("button", { name: /^create file$/i })
    );
    expect(await screen.findByText(/file name is required/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/file name/i), "solution.js");
    expect((screen.getByLabelText(/language/i) as HTMLSelectElement).value).toBe(
      "javascript"
    );
    await user.click(
      within(dialog).getByRole("button", { name: /^create file$/i })
    );

    await waitFor(() => expect(window.location.pathname).toBe(fileUrl));
    expect(createBody).toEqual({ name: "solution.js", language: "javascript" });
    expect(await screen.findByRole("button", { name: /^run$/i })).toBeInTheDocument();
  });

  it("shows a conflict message when the file name is taken", async () => {
    const user = userEvent.setup();
    mockApi({
      "GET /api/auth/me": () => jsonResponse(200, { user: USER }),
      [`GET /api/rooms/${ROOM_ID}`]: () => jsonResponse(200, roomDetail("OWNER", [])),
      [`POST /api/rooms/${ROOM_ID}/files`]: () =>
        jsonResponse(409, {
          error: {
            code: "FILE_ALREADY_EXISTS",
            message: "A file with this name already exists",
          },
        }),
    });
    window.history.pushState({}, "", `/rooms/${ROOM_ID}`);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /new file/i }));
    await user.type(screen.getByLabelText(/file name/i), "main.py");
    await user.click(
      within(screen.getByRole("dialog", { name: /new file/i })).getByRole("button", {
        name: /^create file$/i,
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/already exists/i);
  });
});
