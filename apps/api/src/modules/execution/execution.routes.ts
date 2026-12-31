import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ExecuteCodeSchema, UuidSchema } from "@live-code-editor/shared";
import { parseOrThrow } from "../../lib/http-error.js";
import { createRequireAuth, getAuthUser } from "../auth/auth.guard.js";
import type { AuthService } from "../auth/auth.service.js";
import type { ExecutionService } from "./execution.service.js";

const ExecuteParamsSchema = z.object({
  roomId: UuidSchema,
  fileId: UuidSchema,
});

export interface ExecutionRoutesOptions {
  authService: AuthService;
  executionService: ExecutionService;
}

export async function registerExecutionRoutes(
  app: FastifyInstance,
  options: ExecutionRoutesOptions
) {
  const { authService, executionService } = options;
  const requireAuth = createRequireAuth(authService);

  app.post(
    "/api/rooms/:roomId/files/:fileId/execute",
    { preHandler: [requireAuth] },
    async (request) => {
      const user = getAuthUser(request);
      const { roomId, fileId } = parseOrThrow(ExecuteParamsSchema, request.params);
      const input = parseOrThrow(ExecuteCodeSchema, request.body ?? {});
      const result = await executionService.executeFile(roomId, fileId, user.id, input);
      return result;
    }
  );
}
