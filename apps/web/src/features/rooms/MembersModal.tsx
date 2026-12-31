import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AddMemberSchema, type AssignableRoomRole } from "@live-code-editor/shared";
import { RoleBadge } from "../../components/RoleBadge";
import { ApiError } from "../../lib/api";
import { roomsApi, type RoomDetail, type RoomMember } from "../../lib/rooms-api";
import { useAuth } from "../auth/auth-context";

interface MembersModalProps {
  roomId: string;
  roomName: string;
  onClose: () => void;
  onMembershipChanged: () => void;
  onLeftRoom?: () => void;
}

export function MembersModal({
  roomId,
  roomName,
  onClose,
  onMembershipChanged,
  onLeftRoom,
}: MembersModalProps) {
  const { user, retrySessionCheck } = useAuth();
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AssignableRoomRole>("EDITOR");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadRoom = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { room: detail } = await roomsApi.get(roomId);
      setRoom(detail);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setLoadError(
        err instanceof Error ? err.message : "Failed to load room members."
      );
    } finally {
      setLoading(false);
    }
  }, [roomId, retrySessionCheck]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const isOwner = room?.role === "OWNER";

  async function handleAddMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddError(null);
    setFieldErrors({});

    const parsed = AddMemberSchema.safeParse({ email, role });
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join(".");
        if (key && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setAdding(true);
    try {
      const { member } = await roomsApi.addMember(roomId, parsed.data);
      setRoom((prev) =>
        prev ? { ...prev, members: [...prev.members, member] } : prev
      );
      setEmail("");
      setRole("EDITOR");
      onMembershipChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          await retrySessionCheck();
          return;
        }
        setAddError(err.message);
        setFieldErrors(err.fieldErrors);
      } else {
        setAddError("Could not add member right now.");
      }
    } finally {
      setAdding(false);
    }
  }

  async function handleRoleChange(member: RoomMember, nextRole: AssignableRoomRole) {
    if (member.role === nextRole) {
      return;
    }
    setActionError(null);
    setBusyUserId(member.userId);
    try {
      const { member: updated } = await roomsApi.updateMemberRole(
        roomId,
        member.userId,
        { role: nextRole }
      );
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              members: prev.members.map((m) =>
                m.userId === updated.userId ? updated : m
              ),
            }
          : prev
      );
      onMembershipChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setActionError(
        err instanceof Error ? err.message : "Could not update member role."
      );
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleRemove(member: RoomMember) {
    setActionError(null);
    setBusyUserId(member.userId);
    const isSelf = user?.id === member.userId;
    try {
      await roomsApi.removeMember(roomId, member.userId);
      if (isSelf) {
        onMembershipChanged();
        onLeftRoom?.();
        onClose();
        return;
      }
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              members: prev.members.filter((m) => m.userId !== member.userId),
            }
          : prev
      );
      onMembershipChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await retrySessionCheck();
        return;
      }
      setActionError(
        err instanceof Error ? err.message : "Could not remove member."
      );
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 px-4 py-6 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="members-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2
              id="members-modal-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Room Members
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{roomName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close members dialog"
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Close
          </button>
        </div>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2.5 py-8 text-sm text-slate-500 dark:text-slate-400">
              <span
                aria-hidden="true"
                className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-slate-700 dark:border-t-sky-400"
              />
              <span>Loading members...</span>
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-center dark:border-rose-500/40 dark:bg-rose-950/50"
            >
              <p className="text-sm text-rose-800 dark:text-rose-200">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadRoom()}
                className="mt-3 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
              >
                Retry
              </button>
            </div>
          ) : room ? (
            <>
              {isOwner ? (
                <form
                  onSubmit={handleAddMember}
                  noValidate
                  className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/70"
                >
                  <div className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                    Invite Collaborator
                  </div>
                  {addError ? (
                    <div
                      role="alert"
                      className="mb-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-200"
                    >
                      {addError}
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="flex-1">
                      <label htmlFor="invite-email" className="sr-only">
                        Member email
                      </label>
                      <input
                        id="invite-email"
                        type="email"
                        placeholder="collaborator@example.com"
                        disabled={adding}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder-slate-500"
                      />
                    </div>
                    <div>
                      <label htmlFor="invite-role" className="sr-only">
                        Member role
                      </label>
                      <select
                        id="invite-role"
                        disabled={adding}
                        value={role}
                        onChange={(e) =>
                          setRole(e.target.value as AssignableRoomRole)
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:w-32"
                      >
                        <option value="EDITOR">EDITOR</option>
                        <option value="VIEWER">VIEWER</option>
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={adding}
                      className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
                    >
                      {adding ? "Adding..." : "Add"}
                    </button>
                  </div>
                  {fieldErrors.email ? (
                    <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
                      {fieldErrors.email}
                    </p>
                  ) : null}
                </form>
              ) : null}

              {actionError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-200"
                >
                  {actionError}
                </div>
              ) : null}

              <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {room.members.map((member) => {
                  const isSelf = user?.id === member.userId;
                  const canRemove =
                    member.role !== "OWNER" && (isOwner || isSelf);
                  const isBusy = busyUserId === member.userId;

                  return (
                    <li
                      key={member.userId}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {member.displayName}
                          </span>
                          {isSelf ? (
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              (you)
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                          {member.email}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {isOwner && member.role !== "OWNER" ? (
                          <select
                            aria-label={`Role for ${member.displayName}`}
                            disabled={isBusy}
                            value={member.role}
                            onChange={(e) =>
                              void handleRoleChange(
                                member,
                                e.target.value as AssignableRoomRole
                              )
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          >
                            <option value="EDITOR">EDITOR</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                        ) : (
                          <RoleBadge role={member.role} />
                        )}

                        {canRemove ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRemove(member)}
                            className="rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-60 dark:border-rose-500/40 dark:text-rose-300 dark:hover:bg-rose-950/60"
                          >
                            {isBusy
                              ? "Saving..."
                              : isSelf
                                ? "Leave"
                                : "Remove"}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
