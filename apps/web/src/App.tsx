import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppHeader } from "./components/AppHeader";
import { ThemeToggle } from "./components/ThemeToggle";
import { AuthProvider, useAuth } from "./features/auth/auth-context";
import { AuthScreen } from "./features/auth/AuthScreen";
import { ThemeProvider } from "./features/theme/theme-context";

function AuthenticatedWorkspacePlaceholder() {
  const { user } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <AppHeader />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-xs dark:border-slate-800 dark:bg-slate-900/70">
          <span className="inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
            Session Active
          </span>
          <h1 className="mt-3 text-xl font-semibold text-slate-900 dark:text-slate-100">
            Welcome, {user?.displayName}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Authenticated as{" "}
            <span className="font-medium text-slate-900 dark:text-slate-200">
              {user?.email}
            </span>{" "}
            via server-side HttpOnly session cookie. Next up: the Rooms dashboard.
          </p>
        </div>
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
      <Route path="/rooms" element={<AuthenticatedWorkspacePlaceholder />} />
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
