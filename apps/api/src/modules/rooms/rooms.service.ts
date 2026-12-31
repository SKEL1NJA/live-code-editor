import { Prisma, type PrismaClient, type RoomRole } from "@prisma/client";
import type {
  AddMemberInput,
  CreateRoomInput,
  UpdateMemberRoleInput,
} from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";

export interface RoomPermissionHooks {
  onMemberRoleUpdated?: (roomId: string, userId: string, role: RoomRole) => void;
  onMemberRemoved?: (roomId: string, userId: string) => void;
}

export class RoomsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly hooks: RoomPermissionHooks = {}
  ) {}

  async requireMembership(roomId: string, userId: string, allowedRoles?: RoomRole[]) {
    const membership = await this.prisma.roomMember.findUnique({
      where: {
        roomId_userId: { roomId, userId },
      },
    });

    if (!membership) {
      throw new HttpError(403, "FORBIDDEN", "You do not have access to this room");
    }

    if (allowedRoles && !allowedRoles.includes(membership.role)) {
      throw new HttpError(403, "FORBIDDEN", "Insufficient permissions for this action");
    }

    return membership;
  }

  async createRoom(userId: string, input: CreateRoomInput) {
    const room = await this.prisma.$transaction(async (tx) => {
      const created = await tx.room.create({
        data: {
          name: input.name,
          ownerId: userId,
        },
      });

      await tx.roomMember.create({
        data: {
          roomId: created.id,
          userId,
          role: "OWNER",
        },
      });

      return created;
    });

    return {
      ...room,
      role: "OWNER" as RoomRole,
    };
  }

  async listRooms(userId: string) {
    const memberships = await this.prisma.roomMember.findMany({
      where: { userId },
      orderBy: { room: { updatedAt: "desc" } },
      include: {
        room: {
          include: {
            _count: {
              select: { members: true, files: true },
            },
          },
        },
      },
    });

    return memberships.map((membership) => ({
      id: membership.room.id,
      name: membership.room.name,
      ownerId: membership.room.ownerId,
      role: membership.role,
      memberCount: membership.room._count.members,
      fileCount: membership.room._count.files,
      createdAt: membership.room.createdAt,
      updatedAt: membership.room.updatedAt,
    }));
  }

  async getRoom(roomId: string, userId: string) {
    const membership = await this.requireMembership(roomId, userId);

    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        members: {
          orderBy: { joinedAt: "asc" },
          include: {
            user: {
              select: {
                id: true,
                email: true,
                displayName: true,
              },
            },
          },
        },
        files: {
          orderBy: { name: "asc" },
          select: {
            id: true,
            name: true,
            language: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!room) {
      throw new HttpError(404, "ROOM_NOT_FOUND", "Room not found");
    }

    return {
      id: room.id,
      name: room.name,
      ownerId: room.ownerId,
      role: membership.role,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      members: room.members.map((m) => ({
        userId: m.userId,
        email: m.user.email,
        displayName: m.user.displayName,
        role: m.role,
        joinedAt: m.joinedAt,
      })),
      files: room.files,
    };
  }

  async addMember(roomId: string, actorUserId: string, input: AddMemberInput) {
    await this.requireMembership(roomId, actorUserId, ["OWNER"]);

    const targetUser = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, displayName: true },
    });

    if (!targetUser) {
      throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    }

    try {
      const created = await this.prisma.roomMember.create({
        data: {
          roomId,
          userId: targetUser.id,
          role: input.role,
        },
      });

      return {
        userId: targetUser.id,
        email: targetUser.email,
        displayName: targetUser.displayName,
        role: created.role,
        joinedAt: created.joinedAt,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "ALREADY_MEMBER", "User is already a member of this room");
      }
      throw error;
    }
  }

  async updateMemberRole(
    roomId: string,
    actorUserId: string,
    targetUserId: string,
    input: UpdateMemberRoleInput
  ) {
    await this.requireMembership(roomId, actorUserId, ["OWNER"]);

    const existing = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId: targetUserId } },
    });

    if (!existing) {
      throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found in this room");
    }

    if (existing.role === "OWNER") {
      throw new HttpError(400, "CANNOT_MODIFY_OWNER", "Cannot change the role of the room owner");
    }

    const updated = await this.prisma.roomMember.update({
      where: { roomId_userId: { roomId, userId: targetUserId } },
      data: { role: input.role },
      include: {
        user: {
          select: { id: true, email: true, displayName: true },
        },
      },
    });

    this.hooks.onMemberRoleUpdated?.(roomId, targetUserId, updated.role);

    return {
      userId: updated.userId,
      email: updated.user.email,
      displayName: updated.user.displayName,
      role: updated.role,
      joinedAt: updated.joinedAt,
    };
  }

  async removeMember(roomId: string, actorUserId: string, targetUserId: string) {
    const actorMembership = await this.requireMembership(roomId, actorUserId);

    const isSelf = actorUserId === targetUserId;
    if (actorMembership.role !== "OWNER" && !isSelf) {
      throw new HttpError(403, "FORBIDDEN", "Only the room owner can remove other members");
    }

    const targetMembership = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId: targetUserId } },
    });

    if (!targetMembership) {
      throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found in this room");
    }

    if (targetMembership.role === "OWNER") {
      throw new HttpError(400, "OWNER_CANNOT_LEAVE", "Room owner cannot be removed from the room");
    }

    await this.prisma.roomMember.delete({
      where: { roomId_userId: { roomId, userId: targetUserId } },
    });

    this.hooks.onMemberRemoved?.(roomId, targetUserId);
  }
}
