import type {
  CodeReviewResult,
  CreateFileInput,
  ExecuteCodeInput,
  RenameFileInput,
} from "@live-code-editor/shared";
import { apiRequest } from "./api";
import type { RoomFileSummary } from "./rooms-api";

export type { CodeReviewResult };

export interface FileRecord extends RoomFileSummary {
  roomId: string;
  content: string;
}

export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

export const filesApi = {
  create(roomId: string, input: CreateFileInput) {
    return apiRequest<{ file: FileRecord }>(`/api/rooms/${roomId}/files`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  get(roomId: string, fileId: string) {
    return apiRequest<{ file: FileRecord }>(`/api/rooms/${roomId}/files/${fileId}`);
  },
  rename(roomId: string, fileId: string, input: RenameFileInput) {
    return apiRequest<{ file: FileRecord }>(`/api/rooms/${roomId}/files/${fileId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },
  remove(roomId: string, fileId: string) {
    return apiRequest<void>(`/api/rooms/${roomId}/files/${fileId}`, {
      method: "DELETE",
    });
  },
  execute(roomId: string, fileId: string, input: ExecuteCodeInput) {
    return apiRequest<ExecutionResult>(
      `/api/rooms/${roomId}/files/${fileId}/execute`,
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    );
  },
  review(roomId: string, fileId: string) {
    return apiRequest<CodeReviewResult>(
      `/api/rooms/${roomId}/files/${fileId}/review`,
      {
        method: "POST",
      }
    );
  },
};
