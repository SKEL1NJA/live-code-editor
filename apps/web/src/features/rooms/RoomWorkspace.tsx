import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AppHeader } from "../../components/AppHeader";
import { RoleBadge } from "../../components/RoleBadge";
import { ApiError } from "../../lib/api";
import type { FileRecord } from "../../lib/files-api";
import { roomsApi, type RoomDetail, type RoomFileSummary } from "../../lib/rooms-api";
import { useAuth } from "../auth/auth-context";
import { FileEditorPane } from "../editor/FileEditorPane";
import { CreateFileDialog, DeleteFileDialog, RenameFileDialog } from "./FileDialogs";
import { MembersModal } from "./MembersModal";

type DialogState =
  | { type: "create" }
  | { type: "rename"; file: RoomFileSummary }
  | { type: "delete"; file: RoomFileSummary };

interface LoadError {
  message: string;
  status: number;
}

function toSummary(file: FileRecord): RoomFileSummary {
  return {
    id: file.id,
    name: file.name,
    language: file.language,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
  };
}

function sortByName(files: RoomFileSummary[]): RoomFileSummary[] {
  return [...files].sort((a, b) => a.name.localeCompare(b.name));
}

export function RoomWorkspace() {
  const { roomId, fileId } = useParams<{ roomId: string; fileId?: string }>();
  const navigate = useNavigate();
  const { retrySessionCheck } = useAuth();

  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<LoadError | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [showMembers, setShowMembers] = useState(false);

  const loadRoom = useCallback(
    async (silent: boolean) => {
      if (!roomId) {
        return;
      }
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const { room: detail } = await roomsApi.get(roomId);
        setRoom(detail);
        setError(null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          await retrySessionCheck();
          return;
        }
        const status = err instanceof ApiError ? err.status : 0;
        if (!silent || status === 403 || status === 404) {
          setError({
            message: err instanceof Error ? err.message : "Failed to load this room.",
            status,
          });
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [roomId, retrySessionCheck]
  );

  useEffect(() => {
    void loadRoom(false);
  }, [loadRoom]);

  useEffect(() => {
    const handleFocus = () => void loadRoom(true);
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [loadRoom]);

  const firstFileId = room?.files[0]?.id;
  const loadedRoomId = room?.id;
  useEffect(() => {
    if (loadedRoomId && !fileId && firstFileId) {
      navigate(`/rooms/${loadedRoomId}/files/${firstFileId}`, { replace: true });
    }
  }, [loadedRoomId, fileId, firstFileId, navigate]);

  const handleSessionExpired = useCallback(() => {
    setDialog(null);
    void retrySessionCheck();
  }, [retrySessionCheck]);

  function updateFiles(update: (files: RoomFileSummary[]) => RoomFileSummary[]) {
    setRoom((prev) => (prev ? { ...prev, files: sortByName(update(prev.files)) } : prev));
  }

  function handleCreated(file: FileRecord) {
    updateFiles((files) => [...files, toSummary(file)]);
    setDialog(null);
    navigate(`/rooms/${file.roomId}/files/${file.id}`);
  }

  function handleRenamed(file: FileRecord) {
    updateFiles((files) => files.map((f) => (f.id === file.id ? toSummary(file) : f)));
    setDialog(null);
  }

  function handleDeleted(deletedId: string) {
    const remaining = room?.files.filter((f) => f.id !== deletedId) ?? [];
    updateFiles((files) => files.filter((f) => f.id !== deletedId));
    setDialog(null);
    if (deletedId === fileId && roomId) {
      const next = remaining[0];
      navigate(next ? `/rooms/${roomId}/files/${next.id}` : `/rooms/${roomId}`, {
        replace: true,
      });
    }
  }

  function handleFileGone() {
    if (!roomId) {
      return;
    }
    void loadRoom(true);
    navigate(`/rooms/${roomId}`, { replace: true });
  }

  const canEdit = room?.role === "OWNER" || room?.role === "EDITOR";
  const activeFile = room?.files.find((f) => f.id === fileId);

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100">
      <AppHeader />

      {loading ? (
        <div
          role="status"
          className="flex flex-1 items-center justify-center gap-2.5 text-sm text-slate-500 dark:text-slate-400"
        >
          <span
            aria-hidden="true"
            className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
          />
          Opening room...
        </div>
      ) : error ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div
            role="alert"
            className="max-w-md rounded-2xl border border-rose-300 bg-white p-6 text-center dark:border-rose-500/30 dark:bg-slate-900"
          >
            <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Could not open this room
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              {error.message}
            </p>
            <div className="mt-4 flex justify-center gap-3">
              {error.status !== 403 && error.status !== 404 ? (
                <button
                  type="button"
                  onClick={() => void loadRoom(false)}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
                >
                  Retry
                </button>
              ) : null}
              <Link
                to="/rooms"
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Back to rooms
              </Link>
            </div>
          </div>
        </div>
      ) : room ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900/95">
            <div className="flex min-w-0 items-center gap-3">
              <Link
                to="/rooms"
                className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                ← Rooms
              </Link>
              <h1 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                {room.name}
              </h1>
              <RoleBadge role={room.role} />
            </div>

            <div className="flex items-center gap-2">
              {room.files.length === 0 && canEdit ? (
                <button
                  type="button"
                  onClick={() => setDialog({ type: "create" })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  New file
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setShowMembers(true)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Members ({room.members.length})
              </button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            {room.files.length === 0 ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="max-w-md rounded-2xl border border-dashed border-slate-300 bg-white/80 p-10 text-center dark:border-slate-700 dark:bg-slate-900/40">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    No files yet
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                    {canEdit
                      ? "Create a file to open the split code editor and sandbox runner."
                      : "Ask an editor in this room to create a file."}
                  </p>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => setDialog({ type: "create" })}
                      className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
                    >
                      Create file
                    </button>
                  ) : null}
                </div>
              </div>
            ) : activeFile ? (
              <FileEditorPane
                key={activeFile.id}
                roomId={room.id}
                files={room.files}
                file={activeFile}
                role={room.role}
                onSelectFile={(nextId) =>
                  navigate(`/rooms/${room.id}/files/${nextId}`)
                }
                onCreateFile={() => setDialog({ type: "create" })}
                onRenameFile={(target) => setDialog({ type: "rename", file: target })}
                onDeleteFile={(target) => setDialog({ type: "delete", file: target })}
                onFileGone={handleFileGone}
              />
            ) : fileId ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <div
                  role="alert"
                  className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-slate-800 dark:bg-slate-900"
                >
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    File not found
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                    This file does not exist in this room. It may have been deleted.
                  </p>
                  <Link
                    to={`/rooms/${room.id}`}
                    className="mt-4 inline-block rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500"
                  >
                    Back to files
                  </Link>
                </div>
              </div>
            ) : null}
          </div>

          {dialog?.type === "create" ? (
            <CreateFileDialog
              roomId={room.id}
              onClose={() => setDialog(null)}
              onCreated={handleCreated}
              onSessionExpired={handleSessionExpired}
            />
          ) : null}
          {dialog?.type === "rename" ? (
            <RenameFileDialog
              roomId={room.id}
              file={dialog.file}
              onClose={() => setDialog(null)}
              onRenamed={handleRenamed}
              onSessionExpired={handleSessionExpired}
            />
          ) : null}
          {dialog?.type === "delete" ? (
            <DeleteFileDialog
              roomId={room.id}
              file={dialog.file}
              onClose={() => setDialog(null)}
              onDeleted={handleDeleted}
              onSessionExpired={handleSessionExpired}
            />
          ) : null}
          {showMembers ? (
            <MembersModal
              roomId={room.id}
              roomName={room.name}
              onClose={() => setShowMembers(false)}
              onMembershipChanged={() => void loadRoom(true)}
              onLeftRoom={() => navigate("/rooms")}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default RoomWorkspace;
