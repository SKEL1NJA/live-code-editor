import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ThemeToggle } from "./components/ThemeToggle";
import { AuthProvider, useAuth } from "./features/auth/auth-context";
import { AuthScreen } from "./features/auth/AuthScreen";
import { RoomsScreen } from "./features/rooms/RoomsScreen";
import { ThemeProvider } from "./features/theme/theme-context";

const LazyRoomWorkspace = lazy(() =>
  import("./features/rooms/RoomWorkspace").then((m) => ({
    default: m.RoomWorkspace,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-slate-600 transition-colors dark:bg-slate-950 dark:text-slate-300">
      <div
        aria-hidden="true"
        className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
      />
      <p className="text-sm">Loading workspace...</p>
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
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        <Route path="/rooms" element={<RoomsScreen />} />
        <Route path="/rooms/:roomId" element={<LazyRoomWorkspace />} />
        <Route path="/rooms/:roomId/files/:fileId" element={<LazyRoomWorkspace />} />
        <Route path="*" element={<Navigate to="/rooms" replace />} />
      </Routes>
    </Suspense>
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
