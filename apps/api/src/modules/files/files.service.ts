import { Prisma, type PrismaClient } from "@prisma/client";
import type { CreateFileInput, RenameFileInput } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import type { RoomsService } from "../rooms/rooms.service.js";

const FILE_SELECT = {
  id: true,
  roomId: true,
  name: true,
  language: true,
  content: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface FileLifecycleHooks {
  onFileDeleted?: (fileId: string) => void;
  getLiveContent?: (fileId: string) => string | null;
}

export class FilesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly roomsService: RoomsService,
    private readonly hooks: FileLifecycleHooks = {}
  ) {}

  async createFile(roomId: string, userId: string, input: CreateFileInput) {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    try {
      return await this.prisma.file.create({
        data: {
          roomId,
          name: input.name,
          language: input.language,
          content: input.content ?? "",
        },
        select: FILE_SELECT,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "FILE_ALREADY_EXISTS", "A file with this name already exists");
      }
      throw error;
    }
  }

  async getFile(roomId: string, userId: string, fileId: string) {
    await this.roomsService.requireMembership(roomId, userId);

    const file = await this.prisma.file.findFirst({
      where: { id: fileId, roomId },
      select: FILE_SELECT,
    });

    if (!file) {
      throw new HttpError(404, "FILE_NOT_FOUND", "File not found");
    }

    const liveContent = this.hooks.getLiveContent?.(fileId);
    return liveContent !== null && liveContent !== undefined
      ? { ...file, content: liveContent }
      : file;
  }

  async renameFile(roomId: string, userId: string, fileId: string, input: RenameFileInput) {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    const existing = await this.prisma.file.findFirst({
      where: { id: fileId, roomId },
      select: { id: true },
    });

    if (!existing) {
      throw new HttpError(404, "FILE_NOT_FOUND", "File not found");
    }

    try {
      return await this.prisma.file.update({
        where: { id: fileId },
        data: { name: input.name },
        select: FILE_SELECT,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "FILE_ALREADY_EXISTS", "A file with this name already exists");
      }
      throw error;
    }
  }

  async deleteFile(roomId: string, userId: string, fileId: string) {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    const result = await this.prisma.file.deleteMany({
      where: { id: fileId, roomId },
    });

    if (result.count === 0) {
      throw new HttpError(404, "FILE_NOT_FOUND", "File not found");
    }

    this.hooks.onFileDeleted?.(fileId);
  }
}
