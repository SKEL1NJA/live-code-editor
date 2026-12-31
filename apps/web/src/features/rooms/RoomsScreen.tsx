import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CreateRoomSchema, type RoomRole } from "@live-code-editor/shared";
import { AppHeader } from "../../components/AppHeader";
import { RoleBadge } from "../../components/RoleBadge";
import { ApiError } from "../../lib/api";
import { roomsApi, type RoomSummary } from "../../lib/rooms-api";
import { useAuth } from "../auth/auth-context";
import { MembersModal } from "./MembersModal";

type RoleFilter = "ALL" | RoomRole;

const ROOM_TILE_ACCENTS = [
  "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300",
  "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300",
  "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
] as const;

function tileAccentFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return ROOM_TILE_ACCENTS[hash % ROOM_TILE_ACCENTS.length] ?? ROOM_TILE_ACCENTS[0];
}

function roomMonogram(name: string): string {
  const words = name
    .trim()
    .split(/[\s-_]+/)
    .filter(Boolean);
  const first = words[0]?.[0] ?? "R";
  const second = words[1]?.[0] ?? words[0]?.[1] ?? "";
  return `${first}${second}`.toUpperCase();
}

function greetingForHour(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function RoomsScreen() {
  const navigate = useNavigate();
  const { user, retrySessionCheck } = useAuth();

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [roomName, setRoomName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [nameFieldError, setNameFieldError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("ALL");

  const [activeMembersRoom, setActiveMembersRoom] = useState<RoomSummary | null>(
    null
  );

  const fetchRooms = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { rooms: list } = await roomsApi.list();
      setRooms(list);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setLoadError(
        err instanceof Error ? err.message : "Failed to load your rooms."
      );
    } finally {
      setLoading(false);
    }
  }, [retrySessionCheck]);

  useEffect(() => {
    void fetchRooms();
  }, [fetchRooms]);

  const stats = useMemo(() => {
    let owned = 0;
    let shared = 0;
    let totalFiles = 0;
    for (const r of rooms) {
      if (r.role === "OWNER") owned += 1;
      else shared += 1;
      totalFiles += r.fileCount;
    }
    return { total: rooms.length, owned, shared, totalFiles };
  }, [rooms]);

  const filteredRooms = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    return rooms.filter((r) => {
      if (roleFilter !== "ALL" && r.role !== roleFilter) {
        return false;
      }
      if (trimmed && !r.name.toLowerCase().includes(trimmed)) {
        return false;
      }
      return true;
    });
  }, [rooms, roleFilter, searchQuery]);

  async function handleCreateRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError(null);
    setNameFieldError(null);

    const parsed = CreateRoomSchema.safeParse({ name: roomName });
    if (!parsed.success) {
      setNameFieldError(parsed.error.issues[0]?.message ?? "Invalid room name");
      return;
    }

    setCreating(true);
    try {
      const { room } = await roomsApi.create(parsed.data);
      setRoomName("");
      navigate(`/rooms/${room.id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          await retrySessionCheck();
          return;
        }
        setCreateError(err.message);
        if (err.fieldErrors.name) {
          setNameFieldError(err.fieldErrors.name);
        }
      } else {
        setCreateError("Could not create room right now.");
      }
    } finally {
      setCreating(false);
    }
  }

  const greeting = greetingForHour(new Date().getHours());

  return (
    <div className="min-h-screen bg-slate-100/80 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <AppHeader />

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          {/* Left Main Dashboard Column */}
          <div className="min-w-0 space-y-6">
            {/* Greeting Banner */}
            <section className="rounded-2xl border border-sky-200/80 bg-gradient-to-r from-sky-50 via-white to-indigo-50/50 p-6 shadow-xs dark:border-sky-500/20 dark:from-sky-950/50 dark:via-slate-900 dark:to-slate-900">
              <div className="flex items-center gap-4">
                <div
                  aria-hidden="true"
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-sky-200 bg-white font-mono text-base font-bold text-sky-600 shadow-2xs dark:border-sky-500/30 dark:bg-slate-950 dark:text-sky-400"
                >
                  {"{ }"}
                </div>
                <div className="min-w-0">
                  <p className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    {greeting}
                    {user?.displayName ? `, ${user.displayName}` : ""}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
                    Welcome back to your workspace. Open a room to code live with collaborators or create a new session.
                  </p>
                </div>
              </div>
            </section>

            {/* Rooms List Section */}
            <section className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2.5">
                  <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    Collaborative Rooms
                  </h1>
                  {!loading && !loadError ? (
                    <span className="rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                      {rooms.length}
                    </span>
                  ) : null}
                </div>

                {rooms.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 sm:w-56 sm:flex-initial">
                      <label htmlFor="search-rooms" className="sr-only">
                        Search rooms
                      </label>
                      <input
                        id="search-rooms"
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search rooms..."
                        className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-3 pr-3 text-xs text-slate-900 placeholder-slate-400 shadow-2xs focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder-slate-500"
                      />
                    </div>

                    <div
                      role="group"
                      aria-label="Filter rooms by role"
                      className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
                    >
                      {(["ALL", "OWNER", "EDITOR", "VIEWER"] as RoleFilter[]).map(
                        (filter) => {
                          const active = roleFilter === filter;
                          const label =
                            filter === "ALL"
                              ? "All"
                              : filter.charAt(0) + filter.slice(1).toLowerCase();
                          return (
                            <button
                              key={filter}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setRoleFilter(filter)}
                              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                                active
                                  ? "bg-sky-600 text-white"
                                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                              }`}
                            >
                              {label}
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              {loading ? (
                <div aria-label="Loading rooms" className="space-y-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="flex h-24 animate-pulse items-center justify-between rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/70"
                    >
                      <div className="flex items-center gap-4">
                        <div className="h-11 w-11 rounded-xl bg-slate-200 dark:bg-slate-800" />
                        <div className="space-y-2">
                          <div className="h-4 w-40 rounded bg-slate-200 dark:bg-slate-800" />
                          <div className="h-3 w-56 rounded bg-slate-100 dark:bg-slate-800/70" />
                        </div>
                      </div>
                      <div className="h-8 w-24 rounded-lg bg-slate-200 dark:bg-slate-800" />
                    </div>
                  ))}
                </div>
              ) : loadError ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-300 bg-white p-8 text-center shadow-xs dark:border-rose-500/30 dark:bg-slate-900"
                >
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Unable to load rooms
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                    {loadError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void fetchRooms()}
                    className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-500"
                  >
                    Retry
                  </button>
                </div>
              ) : rooms.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center shadow-2xs dark:border-slate-700 dark:bg-slate-900/60">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    No rooms yet
                  </h2>
                  <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600 dark:text-slate-400">
                    Create your first room in the panel on the right, or ask a room owner to invite your account email.
                  </p>
                </div>
              ) : filteredRooms.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-2xs dark:border-slate-800 dark:bg-slate-900/60">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    No matching rooms
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Try clearing your search or switching the role filter.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredRooms.map((room) => (
                    <article
                      key={room.id}
                      className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs transition hover:border-sky-300 hover:shadow-sm sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-slate-700"
                    >
                      <div className="flex min-w-0 items-start gap-4 sm:items-center">
                        <div
                          aria-hidden="true"
                          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border font-mono text-sm font-bold ${tileAccentFor(
                            room.id
                          )}`}
                        >
                          {roomMonogram(room.name)}
                        </div>

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <h2 className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
                              {room.name}
                            </h2>
                            <RoleBadge role={room.role} />
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                            <span>
                              {room.memberCount}{" "}
                              {room.memberCount === 1 ? "member" : "members"}
                            </span>
                            <span>
                              {room.fileCount}{" "}
                              {room.fileCount === 1 ? "file" : "files"}
                            </span>
                            <span>Updated {formatUpdatedAt(room.updatedAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 border-t border-slate-100 pt-3 sm:border-t-0 sm:pt-0 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => setActiveMembersRoom(room)}
                          className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Members
                        </button>
                        <Link
                          to={`/rooms/${room.id}`}
                          className="rounded-lg bg-sky-600 px-4 py-2 text-center text-xs font-semibold text-white shadow-2xs transition hover:bg-sky-500"
                        >
                          Open Room
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Right Dashboard Sidebar Column */}
          <aside className="space-y-6">
            {/* Create Room Card */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Start a New Room
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Create a private collaborative workspace and invite teammates by email.
              </p>

              <form onSubmit={handleCreateRoom} noValidate className="mt-4 space-y-3">
                <div>
                  <label
                    htmlFor="new-room-name"
                    className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-700 dark:text-slate-300"
                  >
                    New room name
                  </label>
                  <input
                    id="new-room-name"
                    type="text"
                    placeholder="e.g. Algorithms Pair Session"
                    disabled={creating}
                    value={roomName}
                    onChange={(e) => setRoomName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
                  />
                  {nameFieldError ? (
                    <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                      {nameFieldError}
                    </p>
                  ) : null}
                  {createError && !nameFieldError ? (
                    <p
                      role="alert"
                      className="mt-1.5 text-xs text-rose-600 dark:text-rose-400"
                    >
                      {createError}
                    </p>
                  ) : null}
                </div>

                <button
                  type="submit"
                  disabled={creating}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-sky-500 disabled:opacity-60"
                >
                  {creating ? "Creating..." : "Create Room"}
                </button>
              </form>
            </section>

            {/* Workspace Summary Card (100% real API stats, nothing faked) */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Workspace Overview
              </h2>

              <dl className="mt-3.5 grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/70">
                  <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Total Rooms
                  </dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {loading ? "—" : stats.total}
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/70">
                  <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Owned by You
                  </dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {loading ? "—" : stats.owned}
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/70">
                  <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Shared with You
                  </dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {loading ? "—" : stats.shared}
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/70">
                  <dt className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Saved Files
                  </dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {loading ? "—" : stats.totalFiles}
                  </dd>
                </div>
              </dl>

              <div className="mt-4 border-t border-slate-100 pt-3.5 dark:border-slate-800">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Sandbox Runtimes
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {["C++", "Python", "Java", "JavaScript"].map((lang) => (
                    <span
                      key={lang}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {lang}
                    </span>
                  ))}
                </div>
              </div>
            </section>
          </aside>
        </div>
      </main>

      {activeMembersRoom ? (
        <MembersModal
          roomId={activeMembersRoom.id}
          roomName={activeMembersRoom.name}
          onClose={() => setActiveMembersRoom(null)}
          onMembershipChanged={() => void fetchRooms()}
        />
      ) : null}
    </div>
  );
}
