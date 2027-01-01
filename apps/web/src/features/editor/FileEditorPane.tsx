import {
  lazy,
  Suspense,
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import type { RoomRole } from "@live-code-editor/shared";
import { ApiError } from "../../lib/api";
import { filesApi } from "../../lib/files-api";
import type { RoomFileSummary } from "../../lib/rooms-api";
import { useAuth } from "../auth/auth-context";
import { useTheme } from "../theme/theme-context";
import type { LineJumpTarget } from "./CodeEditor";
import { ConnectionBadge, PresenceBar } from "./EditorChrome";
import { FileSwitcher } from "./FileSwitcher";
import {
  OutputPanel,
  type PanelTab,
  type ReviewState,
  type RunState,
} from "./OutputPanel";
import { useCollab } from "./use-collab";

const LazyCodeEditor = lazy(() =>
  import("./CodeEditor").then((m) => ({ default: m.CodeEditor }))
);

interface FileEditorPaneProps {
  roomId: string;
  files: RoomFileSummary[];
  file: RoomFileSummary;
  role: RoomRole;
  onSelectFile: (fileId: string) => void;
  onCreateFile: () => void;
  onRenameFile: (file: RoomFileSummary) => void;
  onDeleteFile: (file: RoomFileSummary) => void;
  onFileGone: () => void;
}

function describeRunError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) {
      return err.message;
    }
    if (err.status === 429) {
      return "You are running code too often. Wait a few seconds and try again.";
    }
    if (err.status === 403) {
      return "Your role in this room does not allow running code.";
    }
    if (err.status >= 500) {
      return "The sandbox could not run your code. Make sure Docker is running and the sandbox image is built.";
    }
    return err.message;
  }
  return "Could not run your code right now.";
}

function describeReviewError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) {
      return err.message;
    }
    if (err.status === 429) {
      return "You are requesting code reviews too often. Wait a minute and try again.";
    }
    if (err.status === 403) {
      return "Your role in this room does not allow requesting code reviews.";
    }
    if (err.status === 413) {
      return "This file is too large for AI code review (limit: 100,000 characters).";
    }
    if (err.status === 503) {
      if (err.code === "REVIEW_UNAVAILABLE") {
        return "AI code review is not configured on the server. Set GEMINI_API_KEY in .env.";
      }
      return "The AI review model is temporarily overloaded. Try again in a moment.";
    }
    if (err.status === 504) {
      return "AI code review timed out. Please try again.";
    }
    if (err.status >= 500) {
      return "AI code review failed on the server. Please try again.";
    }
    return err.message;
  }
  return "Could not review your code right now.";
}

function GonePanel({
  title,
  message,
  children,
}: {
  title: string;
  message: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div
        role="alert"
        className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {title}
        </h2>
        <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">{message}</p>
        <div className="mt-4 flex justify-center">{children}</div>
      </div>
    </div>
  );
}

const DEFAULT_LEFT_PCT = 52;
const MIN_LEFT_PCT = 28;
const MAX_LEFT_PCT = 72;

export function FileEditorPane({
  roomId,
  files,
  file,
  role,
  onSelectFile,
  onCreateFile,
  onRenameFile,
  onDeleteFile,
  onFileGone,
}: FileEditorPaneProps) {
  const { user, retrySessionCheck } = useAuth();
  const { theme } = useTheme();
  const canEdit = role === "OWNER" || role === "EDITOR";
  const readOnly = !canEdit;

  const { client, snapshot } = useCollab({
    roomId,
    fileId: file.id,
    userId: user?.id ?? "",
    displayName: user?.displayName ?? "",
  });

  const [run, setRun] = useState<RunState>({ phase: "idle" });
  const [review, setReview] = useState<ReviewState>({ phase: "idle" });
  const [activeTab, setActiveTab] = useState<PanelTab>("output");
  const [jumpTarget, setJumpTarget] = useState<LineJumpTarget | null>(null);
  const [stdin, setStdin] = useState("");
  const [leftPercent, setLeftPercent] = useState(DEFAULT_LEFT_PCT);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const handleDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const container = splitContainerRef.current;
      if (!container) {
        return;
      }
      event.preventDefault();
      const target = event.currentTarget;
      target.setPointerCapture(event.pointerId);

      function handleMove(moveEvent: PointerEvent) {
        if (!container) {
          return;
        }
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) {
          return;
        }
        const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
        setLeftPercent(Math.min(MAX_LEFT_PCT, Math.max(MIN_LEFT_PCT, pct)));
      }

      function handleUp() {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
      }

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
    },
    []
  );

  function handleSelectFile(nextFileId: string) {
    if (
      nextFileId !== file.id &&
      snapshot.hasUnsyncedChanges &&
      !window.confirm(
        "You have unsynced edits in this open tab while disconnected. Switching files will discard them. Switch anyway?"
      )
    ) {
      return;
    }
    onSelectFile(nextFileId);
  }

  function handleDownload() {
    const content = client?.text.toString() ?? "";
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function handleRun() {
    if (run.phase === "running") {
      return;
    }
    setActiveTab("output");
    setRun({ phase: "running" });
    try {
      const result = await filesApi.execute(roomId, file.id, {
        stdin: stdin.length > 0 ? stdin : undefined,
      });
      setRun({ phase: "done", result });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setRun({ phase: "error", message: describeRunError(err) });
    }
  }

  async function handleReview() {
    if (review.phase === "reviewing") {
      return;
    }
    setActiveTab("review");
    setReview({ phase: "reviewing" });
    try {
      const result = await filesApi.review(roomId, file.id);
      setReview({ phase: "done", result });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setReview({ phase: "error", message: describeReviewError(err) });
    }
  }

  function handleJumpToLine(line: number) {
    setJumpTarget((prev) => ({ line, nonce: (prev?.nonce ?? 0) + 1 }));
  }

  if (snapshot.closeReason === "revoked") {
    return (
      <GonePanel
        title="You no longer have access"
        message="You were removed from this room, so the live connection was closed."
      >
        <Link
          to="/rooms"
          className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
        >
          Back to rooms
        </Link>
      </GonePanel>
    );
  }

  if (snapshot.closeReason === "deleted") {
    return (
      <GonePanel
        title="This file was deleted"
        message="Someone removed this file, so the live connection was closed."
      >
        <button
          type="button"
          onClick={onFileGone}
          className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
        >
          Back to files
        </button>
      </GonePanel>
    );
  }

  if (snapshot.closeReason === "unauthorized") {
    return (
      <GonePanel title="Your session expired" message="Log in again to keep editing.">
        <button
          type="button"
          onClick={() => void retrySessionCheck()}
          className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
        >
          Log in again
        </button>
      </GonePanel>
    );
  }

  return (
    <div
      ref={splitContainerRef}
      style={{ ["--left-pane-width" as string]: `${leftPercent}%` }}
      className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row"
    >
      {/* Left Column: File/Language Selector Toolbar + Full-Height CodeMirror Editor */}
      <div className="flex min-h-[22rem] min-w-0 flex-1 flex-col border-b border-slate-200 lg:min-h-0 lg:w-[var(--left-pane-width)] lg:flex-none lg:border-b-0 dark:border-slate-800">
        <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex min-w-0 items-center gap-2">
            <FileSwitcher
              files={files}
              activeFile={file}
              onSelect={handleSelectFile}
            />
            {canEdit ? (
              <button
                type="button"
                onClick={onCreateFile}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                New file
              </button>
            ) : (
              <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                Read-only
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <PresenceBar users={snapshot.presence} />
            <ConnectionBadge
              status={snapshot.status}
              attempt={snapshot.attempt}
              onRetry={() => client?.retryNow()}
            />

            <div className="flex items-center gap-1 border-l border-slate-200 pl-2 dark:border-slate-800">
              <button
                type="button"
                aria-label={`Download ${file.name}`}
                title={`Download ${file.name}`}
                onClick={handleDownload}
                className="rounded p-1.5 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-3.5 w-3.5"
                >
                  <path d="M10.75 2.75a.75.75 0 0 0-1.5 0v8.614L6.295 8.235a.75.75 0 1 0-1.09 1.03l4.25 4.5a.75.75 0 0 0 1.09 0l4.25-4.5a.75.75 0 0 0-1.09-1.03l-2.955 3.129V2.75Z" />
                  <path d="M3.5 12.75a.75.75 0 0 0-1.5 0v2.5A2.75 2.75 0 0 0 4.75 18h10.5A2.75 2.75 0 0 0 18 15.25v-2.5a.75.75 0 0 0-1.5 0v2.5c0 .69-.56 1.25-1.25 1.25H4.75c-.69 0-1.25-.56-1.25-1.25v-2.5Z" />
                </svg>
              </button>
              {canEdit ? (
                <>
                  <button
                    type="button"
                    aria-label={`Rename ${file.name}`}
                    title={`Rename ${file.name}`}
                    onClick={() => onRenameFile(file)}
                    className="rounded px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${file.name}`}
                    title={`Delete ${file.name}`}
                    onClick={() => onDeleteFile(file)}
                    className="rounded px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-100 dark:text-rose-400 dark:hover:bg-rose-950/60"
                  >
                    Delete
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </div>

        {snapshot.status === "reconnecting" ? (
          <div
            role="status"
            className="shrink-0 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
          >
            Connection lost — reconnecting. Unsynced edits stay in memory in this open
            tab only and will be lost if you switch files, refresh, or close the tab
            before reconnecting.
          </div>
        ) : null}

        <div className="min-h-0 flex-1 bg-white dark:bg-slate-950">
          {client && snapshot.hasSynced ? (
            <Suspense
              fallback={
                <div
                  role="status"
                  className="flex h-full items-center justify-center gap-2.5 text-sm text-slate-500 dark:text-slate-400"
                >
                  <span
                    aria-hidden="true"
                    className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
                  />
                  Loading editor...
                </div>
              }
            >
              <LazyCodeEditor
                ytext={client.text}
                awareness={client.awareness}
                language={file.language}
                readOnly={readOnly}
                dark={theme === "dark"}
                jumpTarget={jumpTarget}
              />
            </Suspense>
          ) : (
            <div
              role="status"
              className="flex h-full items-center justify-center gap-2.5 text-sm text-slate-500 dark:text-slate-400"
            >
              <span
                aria-hidden="true"
                className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
              />
              {snapshot.status === "reconnecting"
                ? "Waiting for the connection..."
                : "Connecting to the live session..."}
            </div>
          )}
        </div>
      </div>

      {/* Center Draggable Split Handle (matches the reference recording's vertical splitter) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize editor and output panes"
        onPointerDown={handleDividerPointerDown}
        onDoubleClick={() => setLeftPercent(DEFAULT_LEFT_PCT)}
        title="Drag to resize panes (double-click to reset)"
        className="hidden w-2 shrink-0 cursor-col-resize select-none items-center justify-center border-x border-slate-200 bg-slate-100 transition hover:bg-sky-500/20 lg:flex dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-sky-500/20"
      >
        <div className="flex flex-col gap-1">
          <span className="h-1 w-1 rounded-full bg-slate-400 dark:bg-slate-600" />
          <span className="h-1 w-1 rounded-full bg-slate-400 dark:bg-slate-600" />
          <span className="h-1 w-1 rounded-full bg-slate-400 dark:bg-slate-600" />
          <span className="h-1 w-1 rounded-full bg-slate-400 dark:bg-slate-600" />
        </div>
      </div>

      {/* Right Column: Run Toolbar + Always-Visible Stdin Box + Output Box */}
      <div className="flex min-h-[20rem] min-w-0 flex-1 flex-col lg:min-h-0">
        <OutputPanel
          run={run}
          canRun={canEdit}
          onRun={() => void handleRun()}
          stdin={stdin}
          onStdinChange={setStdin}
          onClear={() => setRun({ phase: "idle" })}
          review={review}
          onReview={() => void handleReview()}
          onClearReview={() => setReview({ phase: "idle" })}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          onJumpToLine={handleJumpToLine}
        />
      </div>
    </div>
  );
}
