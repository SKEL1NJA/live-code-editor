import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UuidSchema } from "@live-code-editor/shared";
import { HttpError, parseOrThrow } from "../../lib/http-error.js";
import { SESSION_COOKIE_NAME } from "../auth/auth.guard.js";
import type { AuthService } from "../auth/auth.service.js";
import type { RoomsService } from "../rooms/rooms.service.js";
import type { CollabManager, ConnectionContext } from "./collab.manager.js";

const CollabParamsSchema = z.object({
  roomId: UuidSchema,
  fileId: UuidSchema,
});

declare module "fastify" {
  interface FastifyRequest {
    collabContext: ConnectionContext | null;
  }
}

export interface CollabRoutesOptions {
  authService: AuthService;
  roomsService: RoomsService;
  collabManager: CollabManager;
}

export async function registerCollabRoutes(
  app: FastifyInstance,
  options: CollabRoutesOptions
) {
  const { authService, roomsService, collabManager } = options;

  app.decorateRequest("collabContext", null);

  app.get(
    "/ws/rooms/:roomId/files/:fileId",
    {
      websocket: true,
      preValidation: async (request) => {
        const { roomId, fileId } = parseOrThrow(CollabParamsSchema, request.params);

        const token = request.cookies[SESSION_COOKIE_NAME];
        const session = await authService.getSessionInfo(token);
        if (!session) {
          throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
        }

        const membership = await roomsService.requireMembership(roomId, session.user.id);

        const file = await app.prisma.file.findFirst({
          where: { id: fileId, roomId },
          select: { id: true },
        });
        if (!file) {
          throw new HttpError(404, "FILE_NOT_FOUND", "File not found");
        }

        request.collabContext = {
          roomId,
          fileId,
          userId: session.user.id,
          displayName: session.user.displayName,
          role: membership.role,
          sessionId: session.sessionId,
          sessionExpiresAt: session.expiresAt,
        };
      },
    },
    (socket, request) => {
      if (!request.collabContext) {
        socket.close(4401, "Unauthorized");
        return;
      }
      collabManager.attachConnection(socket, request.collabContext);
    }
  );
}
