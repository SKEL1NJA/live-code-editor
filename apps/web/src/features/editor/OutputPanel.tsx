import type { ExecutionResult } from "../../lib/files-api";

export type RunState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; result: ExecutionResult }
  | { phase: "error"; message: string };

interface OutputPanelProps {
  run: RunState;
  canRun: boolean;
  onRun: () => void;
  stdin: string;
  onStdinChange: (value: string) => void;
  onClear: () => void;
}

function ExitBadge({ result }: { result: ExecutionResult }) {
  if (result.timedOut) {
    return (
      <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
        Timed out
      </span>
    );
  }
  if (result.exitCode === 0) {
    return (
      <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300">
        Exit 0
      </span>
    );
  }
  return (
    <span className="rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300">
      {result.exitCode === null ? "Stopped" : `Exit ${result.exitCode}`}
    </span>
  );
}

export function OutputPanel({
  run,
  canRun,
  onRun,
  stdin,
  onStdinChange,
  onClear,
}: OutputPanelProps) {
  const isRunning = run.phase === "running";

  return (
    <section
      aria-label="Execution and output panel"
      className="flex h-full min-h-0 flex-col bg-white dark:bg-slate-900"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/90 px-3 dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={onRun}
          disabled={!canRun || isRunning}
          title={canRun ? undefined : "Viewers cannot run code"}
          className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isRunning ? (
            <>
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white"
              />
              <span>Running...</span>
            </>
          ) : (
            <span>Run</span>
          )}
        </button>

        <div className="flex items-center gap-2.5">
          {run.phase === "done" ? (
            <>
              <ExitBadge result={run.result} />
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {run.result.durationMs} ms
              </span>
            </>
          ) : null}
          {run.phase === "done" || run.phase === "error" ? (
            <button
              type="button"
              onClick={onClear}
              className="rounded px-2 py-1 text-xs font-medium text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-b border-slate-200 p-3 dark:border-slate-800">
        <label htmlFor="stdin-input" className="sr-only">
          Program input
        </label>
        <textarea
          id="stdin-input"
          value={stdin}
          maxLength={65536}
          rows={4}
          onChange={(e) => onStdinChange(e.target.value)}
          placeholder="Enter input here"
          className="w-full resize-y rounded-md border border-slate-300 bg-slate-50 p-2.5 font-mono text-xs leading-relaxed text-slate-900 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
        />
        <p className="mt-2 rounded bg-slate-100 px-2.5 py-1.5 text-xs text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
          If your code takes input, add it in the above box before running.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center border-b border-slate-200 bg-slate-50/70 px-3 dark:border-slate-800 dark:bg-slate-900/80">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            Output
          </h3>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-slate-50/40 p-3 font-mono text-xs leading-relaxed dark:bg-slate-950">
          {run.phase === "idle" ? (
            <p className="font-sans text-xs text-slate-500 dark:text-slate-400">
              Press Run to execute this file in the sandbox. Output appears here.
            </p>
          ) : run.phase === "running" ? (
            <div
              role="status"
              className="flex items-center gap-2.5 font-sans text-xs text-slate-600 dark:text-slate-300"
            >
              <span
                aria-hidden="true"
                className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
              />
              Running in sandbox...
            </div>
          ) : run.phase === "error" ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 p-3 font-sans text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/50 dark:text-rose-200"
            >
              {run.message}
            </div>
          ) : (
            <div className="space-y-3">
              {run.result.timedOut ? (
                <p className="font-sans text-xs text-amber-700 dark:text-amber-300">
                  The program was stopped because it ran too long.
                </p>
              ) : null}
              {run.result.stdout.length === 0 && run.result.stderr.length === 0 ? (
                <p className="font-sans text-xs text-slate-500 dark:text-slate-400">
                  The program finished without printing anything.
                </p>
              ) : null}
              {run.result.stdout.length > 0 ? (
                <div>
                  <div className="mb-1 font-sans text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    stdout
                  </div>
                  <pre className="whitespace-pre-wrap break-words text-slate-900 dark:text-slate-100">
                    {run.result.stdout}
                  </pre>
                </div>
              ) : null}
              {run.result.stderr.length > 0 ? (
                <div>
                  <div className="mb-1 font-sans text-[11px] font-semibold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                    stderr
                  </div>
                  <pre className="whitespace-pre-wrap break-words text-rose-700 dark:text-rose-300">
                    {run.result.stderr}
                  </pre>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
