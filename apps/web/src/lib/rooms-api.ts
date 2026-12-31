import type {
  AddMemberInput,
  CreateRoomInput,
  Language,
  RoomRole,
  UpdateMemberRoleInput,
} from "@live-code-editor/shared";
import { apiRequest } from "./api";

export interface RoomSummary {
  id: string;
  name: string;
  ownerId: string;
  role: RoomRole;
  memberCount: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomMember {
  userId: string;
  email: string;
  displayName: string;
  role: RoomRole;
  joinedAt: string;
}

export interface RoomFileSummary {
  id: string;
  name: string;
  language: Language;
  createdAt: string;
  updatedAt: string;
}

export interface RoomDetail {
  id: string;
  name: string;
  ownerId: string;
  role: RoomRole;
  createdAt: string;
  updatedAt: string;
  members: RoomMember[];
  files: RoomFileSummary[];
}

export const roomsApi = {
  list() {
    return apiRequest<{ rooms: RoomSummary[] }>("/api/rooms");
  },
  create(input: CreateRoomInput) {
    return apiRequest<{
      room: {
        id: string;
        name: string;
        ownerId: string;
        role: RoomRole;
        createdAt: string;
        updatedAt: string;
      };
    }>("/api/rooms", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  get(roomId: string) {
    return apiRequest<{ room: RoomDetail }>(`/api/rooms/${roomId}`);
  },
  addMember(roomId: string, input: AddMemberInput) {
    return apiRequest<{ member: RoomMember }>(`/api/rooms/${roomId}/members`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  updateMemberRole(roomId: string, userId: string, input: UpdateMemberRoleInput) {
    return apiRequest<{ member: RoomMember }>(
      `/api/rooms/${roomId}/members/${userId}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      }
    );
  },
  removeMember(roomId: string, userId: string) {
    return apiRequest<void>(`/api/rooms/${roomId}/members/${userId}`, {
      method: "DELETE",
    });
  },
};
