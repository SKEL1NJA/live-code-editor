import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../features/auth/auth-context";
import { ThemeToggle } from "./ThemeToggle";

function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

export function AppHeader() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const onRoomsList = location.pathname === "/rooms";
  const inRoomEditor = location.pathname.startsWith("/rooms/");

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
    <header className="shrink-0 border-b border-slate-200 bg-white transition-colors dark:border-slate-800 dark:bg-slate-900">
      <div
        className={`mx-auto flex h-14 items-center justify-between px-4 sm:px-6 ${
          inRoomEditor ? "max-w-none" : "max-w-7xl"
        }`}
      >
        <div className="flex items-center gap-6">
          <Link
            to="/rooms"
            className="flex items-center gap-2.5 text-sm font-semibold text-slate-900 hover:text-sky-600 dark:text-slate-100 dark:hover:text-sky-400"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-200 bg-sky-50 font-mono text-xs font-bold text-sky-600 dark:border-slate-700 dark:bg-slate-950 dark:text-sky-400">
              {"</>"}
            </span>
            <span>Live Code Editor</span>
          </Link>

          <nav aria-label="Main navigation" className="hidden items-center gap-1 sm:flex">
            <Link
              to="/rooms"
              aria-current={onRoomsList ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                onRoomsList
                  ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                  : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-200"
              }`}
            >
              Dashboard
            </Link>
          </nav>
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
              <div className="hidden items-center gap-2.5 border-l border-slate-200 pl-3 sm:flex dark:border-slate-800">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-600 text-xs font-bold text-white"
                >
                  {userInitials(user.displayName)}
                </span>
                <div className="text-left leading-tight">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {user.displayName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {user.email}
                  </div>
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
