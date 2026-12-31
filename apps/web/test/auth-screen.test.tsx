import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("AuthScreen & session flow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    window.history.pushState({}, "", "/");
  });

  it("toggles between dark and light mode and persists preference", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse(401, {
        error: { code: "UNAUTHORIZED", message: "Authentication required" },
      })
    );

    render(<App />);
    await screen.findByRole("heading", { name: /log in to your workspace/i });

    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await user.click(screen.getByRole("button", { name: /switch to light mode/i }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem("lce-theme")).toBe("light");

    await user.click(screen.getByRole("button", { name: /switch to dark mode/i }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem("lce-theme")).toBe("dark");
  });

  it("shows loading while checking session, then renders login screen on 401", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse(401, {
        error: { code: "UNAUTHORIZED", message: "Authentication required" },
      })
    );

    render(<App />);
    expect(screen.getByText(/checking your session/i)).toBeInTheDocument();

    expect(
      await screen.findByRole("heading", { name: /log in to your workspace/i })
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/me",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("shows connection error and allows retry when backend is unreachable", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        jsonResponse(401, {
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        })
      );

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: /could not connect to server/i })
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /retry connection/i }));

    expect(
      await screen.findByRole("heading", { name: /log in to your workspace/i })
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("displays API 401 error on invalid login and succeeds on valid credentials", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse(401, {
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(401, {
          error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          user: {
            id: "11111111-1111-4111-8111-111111111111",
            email: "ada@example.com",
            displayName: "Ada Lovelace",
            createdAt: "2026-12-31T00:00:00.000Z",
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [] }));

    render(<App />);
    await screen.findByRole("heading", { name: /log in to your workspace/i });

    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.type(screen.getByLabelText(/^password$/i), "wrongpass");
    await user.click(screen.getByRole("button", { name: /^log in$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid email or password"
    );

    await user.clear(screen.getByLabelText(/^password$/i));
    await user.type(screen.getByLabelText(/^password$/i), "correctpassword");
    await user.click(screen.getByRole("button", { name: /^log in$/i }));

    expect(
      await screen.findByRole("heading", { name: /collaborative rooms/i })
    ).toBeInTheDocument();
  });

  it("validates registration fields with shared Zod schema and creates an account", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse(401, {
          error: { code: "UNAUTHORIZED", message: "Authentication required" },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(201, {
          user: {
            id: "22222222-2222-4222-8222-222222222222",
            email: "grace@example.com",
            displayName: "Grace Hopper",
            createdAt: "2026-12-31T00:00:00.000Z",
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [] }));

    render(<App />);
    await screen.findByRole("heading", { name: /log in to your workspace/i });

    await user.click(screen.getByRole("tab", { name: /create account/i }));
    await user.type(screen.getByLabelText(/display name/i), "Grace Hopper");
    await user.type(screen.getByLabelText(/email/i), "grace@example.com");
    await user.type(screen.getByLabelText(/^password$/i), "short");
    await user.click(screen.getByRole("button", { name: /^create account$/i }));

    expect(
      await screen.findByText(/password must be at least 8 characters/i)
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await user.clear(screen.getByLabelText(/^password$/i));
    await user.type(screen.getByLabelText(/^password$/i), "strongpass123");
    await user.click(screen.getByRole("button", { name: /^create account$/i }));

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: /collaborative rooms/i })
      ).toBeInTheDocument();
    });
  });
});
