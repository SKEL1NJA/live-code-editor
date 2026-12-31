import type { CollabStatus, PresenceUser } from "../../lib/collab-client";

interface ConnectionBadgeProps {
  status: CollabStatus;
  attempt: number;
  onRetry: () => void;
}

export function ConnectionBadge({ status, attempt, onRetry }: ConnectionBadgeProps) {
  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        Live
      </span>
    );
  }

  if (status === "closed") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-slate-400" />
        Disconnected
      </span>
    );
  }

  const reconnecting = status === "reconnecting";
  return (
    <span className="inline-flex items-center gap-2">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500"
        />
        {reconnecting ? `Reconnecting (attempt ${attempt})` : "Connecting"}
      </span>
      {reconnecting ? (
        <button
          type="button"
          onClick={onRetry}
          className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
        >
          Retry now
        </button>
      ) : null}
    </span>
  );
}

const MAX_VISIBLE_PEOPLE = 5;

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

export function PresenceBar({ users }: { users: PresenceUser[] }) {
  if (users.length === 0) {
    return (
      <span className="text-xs text-slate-500 dark:text-slate-400">Only you here</span>
    );
  }

  const visible = users.slice(0, MAX_VISIBLE_PEOPLE);
  const hidden = users.length - visible.length;

  return (
    <div className="flex items-center gap-2" aria-label="People in this file">
      <div className="flex -space-x-1.5">
        {visible.map((person) => (
          <span
            key={person.userId}
            title={person.role ? `${person.name} (${person.role})` : person.name}
            style={{ backgroundColor: person.color }}
            className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-white text-[10px] font-bold text-white dark:border-slate-900"
          >
            {initialsOf(person.name)}
          </span>
        ))}
      </div>
      <span className="text-xs text-slate-500 dark:text-slate-400">
        {hidden > 0 ? `+${hidden} more` : `${users.length} here`}
      </span>
    </div>
  );
}
