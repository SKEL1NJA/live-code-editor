import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UuidSchema } from "@live-code-editor/shared";
import { parseOrThrow } from "../../lib/http-error.js";
import { createRequireAuth, getAuthUser } from "../auth/auth.guard.js";
import type { AuthService } from "../auth/auth.service.js";
import type { ReviewService } from "./review.service.js";

const ReviewParamsSchema = z.object({
  roomId: UuidSchema,
  fileId: UuidSchema,
});

export interface ReviewRoutesOptions {
  authService: AuthService;
  reviewService: ReviewService;
}

export async function registerReviewRoutes(
  app: FastifyInstance,
  options: ReviewRoutesOptions
) {
  const { authService, reviewService } = options;
  const requireAuth = createRequireAuth(authService);

  app.post(
    "/api/rooms/:roomId/files/:fileId/review",
    { preHandler: [requireAuth] },
    async (request) => {
      const user = getAuthUser(request);
      const { roomId, fileId } = parseOrThrow(ReviewParamsSchema, request.params);
      return reviewService.reviewFile(roomId, fileId, user.id);
    }
  );
}
