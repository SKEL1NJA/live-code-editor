import { useEffect, useState, useSyncExternalStore } from "react";
import { ApiError } from "../../lib/api";
import {
  buildCollabUrl,
  CollabClient,
  IDLE_SNAPSHOT,
  type AccessCheckResult,
  type CollabSnapshot,
} from "../../lib/collab-client";
import { filesApi } from "../../lib/files-api";

const noopSubscribe = () => () => {};
const getIdleSnapshot = () => IDLE_SNAPSHOT;

async function checkFileAccess(roomId: string, fileId: string): Promise<AccessCheckResult> {
  try {
    await filesApi.get(roomId, fileId);
    return "ok";
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) return "unauthorized";
      if (err.status === 403) return "forbidden";
      if (err.status === 404) return "not_found";
    }
    return "unreachable";
  }
}

interface UseCollabArgs {
  roomId: string;
  fileId: string;
  userId: string;
  displayName: string;
}

export function useCollab({ roomId, fileId, userId, displayName }: UseCollabArgs): {
  client: CollabClient | null;
  snapshot: CollabSnapshot;
} {
  const [client, setClient] = useState<CollabClient | null>(null);

  useEffect(() => {
    const next = new CollabClient({
      url: buildCollabUrl(roomId, fileId),
      selfUserId: userId,
      checkAccess: () => checkFileAccess(roomId, fileId),
    });
    next.setLocalUser(displayName, userId);
    next.connect();
    setClient(next);

    const handleOnline = () => next.retryNow();
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (next.getSnapshot().hasUnsyncedChanges) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      next.destroy();
      setClient(null);
    };
  }, [roomId, fileId, userId, displayName]);

  const snapshot = useSyncExternalStore(
    client ? client.subscribe : noopSubscribe,
    client ? client.getSnapshot : getIdleSnapshot
  );

  return { client, snapshot };
}
