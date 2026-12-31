import type { RoomRole } from "@live-code-editor/shared";

const ROLE_STYLES: Record<RoomRole, string> = {
  OWNER:
    "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300",
  EDITOR:
    "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-500/40 dark:bg-sky-500/10 dark:text-sky-300",
  VIEWER:
    "border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

export function RoleBadge({ role }: { role: RoomRole }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${ROLE_STYLES[role]}`}
    >
      {role}
    </span>
  );
}
