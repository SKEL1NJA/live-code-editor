import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../features/auth/auth-context";
import { ThemeToggle } from "./ThemeToggle";

export function AppHeader() {
  const { user, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  async function handleLogout() {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch (err) {
      setLogoutError(err instanceof Error ? err.message : "Failed to log out");
      setLoggingOut(false);
    }
  }

  return (
    <header className="border-b border-slate-200 bg-white/95 transition-colors dark:border-slate-800 dark:bg-slate-900/95">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            to="/rooms"
            className="flex items-center gap-2.5 text-sm font-semibold text-slate-900 hover:text-sky-600 dark:text-slate-100 dark:hover:text-sky-400"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-300 bg-slate-50 font-mono text-xs font-bold text-sky-600 dark:border-slate-700 dark:bg-slate-950 dark:text-sky-400">
              {"</>"}
            </span>
            <span>Live Code Editor</span>
          </Link>
        </div>

        <div className="flex items-center gap-3">
          {logoutError ? (
            <span role="alert" className="text-xs text-rose-600 dark:text-rose-400">
              {logoutError}
            </span>
          ) : null}
          <ThemeToggle />
          {user ? (
            <>
              <div className="hidden text-right sm:block">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                  {user.displayName}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {user.email}
                </div>
              </div>
              <button
                type="button"
                disabled={loggingOut}
                onClick={handleLogout}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-xs transition hover:border-slate-400 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800"
              >
                {loggingOut ? "Logging out..." : "Log Out"}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </header>
  );
}
