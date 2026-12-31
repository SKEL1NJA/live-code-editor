import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CreateFileSchema, RenameFileSchema, UuidSchema } from "@live-code-editor/shared";
import { parseOrThrow } from "../../lib/http-error.js";
import { createRequireAuth, getAuthUser } from "../auth/auth.guard.js";
import type { AuthService } from "../auth/auth.service.js";
import type { FilesService } from "./files.service.js";

const RoomParamsSchema = z.object({
  roomId: UuidSchema,
});

const FileParamsSchema = z.object({
  roomId: UuidSchema,
  fileId: UuidSchema,
});

export interface FilesRoutesOptions {
  authService: AuthService;
  filesService: FilesService;
}

export async function registerFilesRoutes(
  app: FastifyInstance,
  options: FilesRoutesOptions
) {
  const { authService, filesService } = options;
  const requireAuth = createRequireAuth(authService);

  app.post("/api/rooms/:roomId/files", { preHandler: [requireAuth] }, async (request, reply) => {
    const user = getAuthUser(request);
    const { roomId } = parseOrThrow(RoomParamsSchema, request.params);
    const input = parseOrThrow(CreateFileSchema, request.body);
    const file = await filesService.createFile(roomId, user.id, input);
    return reply.status(201).send({ file });
  });

  app.get("/api/rooms/:roomId/files/:fileId", { preHandler: [requireAuth] }, async (request) => {
    const user = getAuthUser(request);
    const { roomId, fileId } = parseOrThrow(FileParamsSchema, request.params);
    const file = await filesService.getFile(roomId, user.id, fileId);
    return { file };
  });

  app.patch(
    "/api/rooms/:roomId/files/:fileId",
    { preHandler: [requireAuth] },
    async (request) => {
      const user = getAuthUser(request);
      const { roomId, fileId } = parseOrThrow(FileParamsSchema, request.params);
      const input = parseOrThrow(RenameFileSchema, request.body);
      const file = await filesService.renameFile(roomId, user.id, fileId, input);
      return { file };
    }
  );

  app.delete(
    "/api/rooms/:roomId/files/:fileId",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const user = getAuthUser(request);
      const { roomId, fileId } = parseOrThrow(FileParamsSchema, request.params);
      await filesService.deleteFile(roomId, user.id, fileId);
      return reply.status(204).send();
    }
  );
}
