import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

const CURRENT_USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  createdAt: "2026-12-31T00:00:00.000Z",
};

const ROOM_ONE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Algorithms Room",
  ownerId: CURRENT_USER.id,
  role: "OWNER" as const,
  memberCount: 2,
  fileCount: 1,
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("RoomsScreen & MembersModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    window.history.pushState({}, "", "/");
  });

  it("shows empty state when user has no rooms", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(200, { user: CURRENT_USER }))
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [] }));

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: /no rooms yet/i })
    ).toBeInTheDocument();
  });

  it("shows error state and retries loading rooms", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(200, { user: CURRENT_USER }))
      .mockResolvedValueOnce(
        jsonResponse(500, {
          error: { code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" },
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [ROOM_ONE] }));

    render(<App />);

    expect(
      await screen.findByRole("heading", { name: /unable to load rooms/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/database unavailable/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^retry$/i }));

    expect(await screen.findByText("Algorithms Room")).toBeInTheDocument();
    expect(screen.getByText("2 members")).toBeInTheDocument();
    expect(screen.getByText("1 file")).toBeInTheDocument();
  });

  it("validates room name and creates a new room", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(200, { user: CURRENT_USER }))
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [] }))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          room: {
            id: ROOM_ONE.id,
            name: "Interview Prep",
            ownerId: CURRENT_USER.id,
            role: "OWNER",
            createdAt: "2026-12-31T00:00:00.000Z",
            updatedAt: "2026-12-31T00:00:00.000Z",
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          room: {
            id: ROOM_ONE.id,
            name: "Interview Prep",
            ownerId: CURRENT_USER.id,
            role: "OWNER",
            createdAt: "2026-12-31T00:00:00.000Z",
            updatedAt: "2026-12-31T00:00:00.000Z",
            members: [
              {
                userId: CURRENT_USER.id,
                email: CURRENT_USER.email,
                displayName: CURRENT_USER.displayName,
                role: "OWNER",
                joinedAt: "2026-12-31T00:00:00.000Z",
              },
            ],
            files: [],
          },
        })
      );

    render(<App />);
    await screen.findByRole("heading", { name: /no rooms yet/i });

    await user.click(screen.getByRole("button", { name: /create room/i }));
    expect(await screen.findByText(/room name is required/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await user.type(screen.getByLabelText(/new room name/i), "Interview Prep");
    await user.click(screen.getByRole("button", { name: /create room/i }));

    expect(
      await screen.findByRole("heading", { name: "Interview Prep" })
    ).toBeInTheDocument();
  });

  it("opens Members modal and allows owner to invite and update roles", async () => {
    const user = userEvent.setup();
    const invitedMember = {
      userId: "22222222-2222-4222-8222-222222222222",
      email: "grace@example.com",
      displayName: "Grace Hopper",
      role: "EDITOR" as const,
      joinedAt: "2026-12-31T00:00:00.000Z",
    };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(200, { user: CURRENT_USER }))
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [ROOM_ONE] }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          room: {
            ...ROOM_ONE,
            members: [
              {
                userId: CURRENT_USER.id,
                email: CURRENT_USER.email,
                displayName: CURRENT_USER.displayName,
                role: "OWNER",
                joinedAt: "2026-12-31T00:00:00.000Z",
              },
            ],
            files: [],
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse(201, { member: invitedMember }))
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [ROOM_ONE] }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          member: { ...invitedMember, role: "VIEWER" },
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [ROOM_ONE] }));

    render(<App />);
    await screen.findByText("Algorithms Room");

    await user.click(screen.getByRole("button", { name: /^members$/i }));
    expect(
      await screen.findByRole("heading", { name: /room members/i })
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/member email/i), "grace@example.com");
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    expect(await screen.findByText("Grace Hopper")).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText("Role for Grace Hopper"),
      "VIEWER"
    );

    await waitFor(() => {
      expect(
        screen.getByLabelText<HTMLSelectElement>("Role for Grace Hopper").value
      ).toBe("VIEWER");
    });
  });

  it("filters rooms by search query and role", async () => {
    const user = userEvent.setup();
    const sharedRoom = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      name: "System Design Review",
      ownerId: "22222222-2222-4222-8222-222222222222",
      role: "VIEWER" as const,
      memberCount: 3,
      fileCount: 4,
      createdAt: "2026-12-31T00:00:00.000Z",
      updatedAt: "2026-12-31T00:00:00.000Z",
    };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(200, { user: CURRENT_USER }))
      .mockResolvedValueOnce(jsonResponse(200, { rooms: [ROOM_ONE, sharedRoom] }));

    render(<App />);
    expect(await screen.findByText("Algorithms Room")).toBeInTheDocument();
    expect(screen.getByText("System Design Review")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^viewer$/i }));
    expect(screen.queryByText("Algorithms Room")).not.toBeInTheDocument();
    expect(screen.getByText("System Design Review")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^all$/i }));
    await user.type(screen.getByLabelText(/search rooms/i), "algo");
    expect(screen.getByText("Algorithms Room")).toBeInTheDocument();
    expect(screen.queryByText("System Design Review")).not.toBeInTheDocument();
  });
});
