import { useCallback, useEffect, useState } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useParams,
} from "react-router-dom";
import { AppHeader } from "./components/AppHeader";
import { RoleBadge } from "./components/RoleBadge";
import { ThemeToggle } from "./components/ThemeToggle";
import { AuthProvider, useAuth } from "./features/auth/auth-context";
import { AuthScreen } from "./features/auth/AuthScreen";
import { RoomsScreen } from "./features/rooms/RoomsScreen";
import { ThemeProvider } from "./features/theme/theme-context";
import { ApiError } from "./lib/api";
import { roomsApi, type RoomDetail } from "./lib/rooms-api";

function RoomWorkspacePlaceholder() {
  const { roomId } = useParams<{ roomId: string }>();
  const { retrySessionCheck } = useAuth();
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRoom = useCallback(async () => {
    if (!roomId) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { room: detail } = await roomsApi.get(roomId);
      setRoom(detail);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load room.");
    } finally {
      setLoading(false);
    }
  }, [roomId, retrySessionCheck]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <AppHeader />
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <div className="mb-4">
          <Link
            to="/rooms"
            className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
          >
            ← Back to Rooms
          </Link>
        </div>

        {loading ? (
          <div className="flex items-center gap-2.5 rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400">
            <span
              aria-hidden="true"
              className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
            />
            <span>Opening room...</span>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-300 bg-white p-6 text-center dark:border-rose-500/30 dark:bg-slate-900"
          >
            <p className="text-sm text-rose-700 dark:text-rose-200">{error}</p>
            <button
              type="button"
              onClick={() => void loadRoom()}
              className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              Retry
            </button>
          </div>
        ) : room ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900/80">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                {room.name}
              </h1>
              <RoleBadge role={room.role} />
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {room.members.length}{" "}
              {room.members.length === 1 ? "member" : "members"} ·{" "}
              {room.files.length} {room.files.length === 1 ? "file" : "files"}.
              Next step: the CodeMirror editor, live cursors, and execution panel.
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}

function AppRoutes() {
  const { status, bootstrapError, retrySessionCheck } = useAuth();

  if (status === "loading") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-slate-600 transition-colors dark:bg-slate-950 dark:text-slate-300">
        <div
          aria-hidden="true"
          className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
        />
        <p className="text-sm">Checking your session...</p>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-slate-50 px-4 transition-colors dark:bg-slate-950">
        <div className="absolute right-4 top-4 sm:right-6 sm:top-6">
          <ThemeToggle />
        </div>
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-rose-300 bg-white p-6 text-center shadow-lg dark:border-rose-500/30 dark:bg-slate-900 dark:shadow-xl"
        >
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Could not connect to server
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {bootstrapError ?? "Unable to verify your session right now."}
          </p>
          <button
            type="button"
            onClick={() => void retrySessionCheck()}
            className="mt-5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-500"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (status === "unauthenticated") {
    return (
      <Routes>
        <Route path="/login" element={<AuthScreen />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/rooms" element={<RoomsScreen />} />
      <Route path="/rooms/:roomId" element={<RoomWorkspacePlaceholder />} />
      <Route path="*" element={<Navigate to="/rooms" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}
