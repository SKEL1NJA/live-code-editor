import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import type { Env } from "./config/env.js";
import { HttpError } from "./lib/http-error.js";
import { registerAuthRoutes } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { CollabManager } from "./modules/collab/collab.manager.js";
import { PrismaCollabPersistence } from "./modules/collab/collab.persistence.js";
import { registerCollabRoutes } from "./modules/collab/collab.routes.js";
import { DockerSandboxRunner, type CodeRunner } from "./modules/execution/docker.runner.js";
import { registerExecutionRoutes } from "./modules/execution/execution.routes.js";
import { ExecutionService } from "./modules/execution/execution.service.js";
import { SlidingWindowRateLimiter } from "./modules/execution/rate-limiter.js";
import { registerFilesRoutes } from "./modules/files/files.routes.js";
import { FilesService } from "./modules/files/files.service.js";
import { registerRoomsRoutes } from "./modules/rooms/rooms.routes.js";
import { RoomsService } from "./modules/rooms/rooms.service.js";
import { registerPrisma } from "./plugins/prisma.js";

export interface BuildAppOptions {
  env: Env;
  prisma?: PrismaClient;
  logger?: boolean;
  collabSaveDebounceMs?: number;
  codeRunner?: CodeRunner;
  executionRateLimit?: { maxRequests: number; windowMs: number };
}

export async function buildApp(options: BuildAppOptions) {
  const {
    env,
    prisma,
    logger = env.NODE_ENV !== "test",
    collabSaveDebounceMs,
    codeRunner,
    executionRateLimit,
  } = options;

  const app = Fastify({ logger });

  app.decorateRequest("authUser", null);

  await app.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true,
  });

  await app.register(cookie);
  await app.register(websocket, {
    options: {
      maxPayload: 1024 * 1024,
    },
  });

  let collabManager: CollabManager | null = null;
  registerPrisma(app, prisma, { autoDisconnect: false });

  app.addHook("onClose", async () => {
    if (collabManager) {
      await collabManager.closeAll();
    }
    await app.prisma.$disconnect();
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }

    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return reply.status(error.statusCode).send({
        error: {
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Bad request",
        },
      });
    }

    request.log.error(error);
    return reply.status(500).send({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal server error",
      },
    });
  });

  app.get("/health", async () => ({ status: "ok" }));

  const persistence = new PrismaCollabPersistence(app.prisma);
  collabManager = new CollabManager({
    persistence,
    saveDebounceMs: collabSaveDebounceMs,
  });

  const authService = new AuthService(app.prisma, env.SESSION_TTL_DAYS);
  const roomsService = new RoomsService(app.prisma, {
    onMemberRoleUpdated: (roomId, userId, role) =>
      collabManager.updateRoomMemberRole(roomId, userId, role),
    onMemberRemoved: (roomId, userId) => collabManager.revokeRoomMember(roomId, userId),
  });
  const filesService = new FilesService(app.prisma, roomsService, {
    onFileDeleted: (fileId) => collabManager.closeFileConnections(fileId),
    getLiveContent: (fileId) => collabManager.getLiveContent(fileId),
  });

  const runner =
    codeRunner ??
    new DockerSandboxRunner({
      image: env.SANDBOX_IMAGE,
      timeoutMs: env.EXECUTION_TIMEOUT_MS,
    });
  const rateLimiter = new SlidingWindowRateLimiter(
    executionRateLimit?.maxRequests ?? 10,
    executionRateLimit?.windowMs ?? 60_000
  );
  const executionService = new ExecutionService(roomsService, filesService, runner, rateLimiter);

  await registerAuthRoutes(app, {
    authService,
    isProduction: env.NODE_ENV === "production",
  });
  await registerRoomsRoutes(app, { authService, roomsService });
  await registerFilesRoutes(app, { authService, filesService });
  await registerCollabRoutes(app, { authService, roomsService, collabManager });
  await registerExecutionRoutes(app, { authService, executionService });

  return app;
}
