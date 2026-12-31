import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CreateRoomSchema } from "@live-code-editor/shared";
import { AppHeader } from "../../components/AppHeader";
import { RoleBadge } from "../../components/RoleBadge";
import { ApiError } from "../../lib/api";
import { roomsApi, type RoomSummary } from "../../lib/rooms-api";
import { useAuth } from "../auth/auth-context";
import { MembersModal } from "./MembersModal";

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
  const { retrySessionCheck } = useAuth();

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [roomName, setRoomName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [nameFieldError, setNameFieldError] = useState<string | null>(null);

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

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <AppHeader />

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="mb-8 flex flex-col gap-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900/80 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Collaborative Rooms
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Open a shared workspace to edit files together in real time and run code in a sandbox.
            </p>
          </div>

          <form
            onSubmit={handleCreateRoom}
            noValidate
            className="w-full max-w-md shrink-0"
          >
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="flex-1">
                <label htmlFor="new-room-name" className="sr-only">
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
              </div>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
              >
                {creating ? "Creating..." : "Create Room"}
              </button>
            </div>
            {nameFieldError ? (
              <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                {nameFieldError}
              </p>
            ) : null}
            {createError && !nameFieldError ? (
              <p role="alert" className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                {createError}
              </p>
            ) : null}
          </form>
        </div>

        {loading ? (
          <div aria-label="Loading rooms" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-40 animate-pulse rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60"
              >
                <div className="h-5 w-2/3 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="mt-3 h-4 w-1/3 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="mt-8 h-8 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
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
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white/80 p-12 text-center dark:border-slate-700 dark:bg-slate-900/40">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No rooms yet
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600 dark:text-slate-400">
              Create your first room above, or ask a room owner to invite your account email.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {rooms.map((room) => (
              <article
                key={room.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900/80 dark:hover:border-slate-700"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
                      {room.name}
                    </h2>
                    <RoleBadge role={room.role} />
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {room.memberCount}{" "}
                      {room.memberCount === 1 ? "member" : "members"}
                    </span>
                    <span>
                      {room.fileCount} {room.fileCount === 1 ? "file" : "files"}
                    </span>
                    <span>Updated {formatUpdatedAt(room.updatedAt)}</span>
                  </div>
                </div>

                <div className="mt-5 flex items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
                  <Link
                    to={`/rooms/${room.id}`}
                    className="flex-1 rounded-lg bg-sky-600 px-3 py-2 text-center text-xs font-semibold text-white transition hover:bg-sky-500"
                  >
                    Open Room
                  </Link>
                  <button
                    type="button"
                    onClick={() => setActiveMembersRoom(room)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Members
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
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
