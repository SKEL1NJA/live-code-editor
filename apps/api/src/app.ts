import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { PrismaClient } from "@prisma/client";
import Fastify from "fastify";
import type { Env } from "./config/env.js";
import { HttpError } from "./lib/http-error.js";
import { registerAuthRoutes } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { CollabManager, type CollabManagerOptions } from "./modules/collab/collab.manager.js";
import { PrismaCollabPersistence } from "./modules/collab/collab.persistence.js";
import { registerCollabRoutes } from "./modules/collab/collab.routes.js";
import { DockerSandboxRunner, type CodeRunner } from "./modules/execution/docker.runner.js";
import { registerExecutionRoutes } from "./modules/execution/execution.routes.js";
import { ExecutionService } from "./modules/execution/execution.service.js";
import {
  ConcurrencyLimiter,
  SlidingWindowRateLimiter,
  type ConcurrencyLimiterOptions,
} from "./modules/execution/rate-limiter.js";
import { registerFilesRoutes } from "./modules/files/files.routes.js";
import { FilesService } from "./modules/files/files.service.js";
import { GeminiCodeReviewer, type CodeReviewer } from "./modules/review/gemini.reviewer.js";
import { registerReviewRoutes } from "./modules/review/review.routes.js";
import { ReviewService, type ReviewServiceOptions } from "./modules/review/review.service.js";
import { registerRoomsRoutes } from "./modules/rooms/rooms.routes.js";
import { RoomsService } from "./modules/rooms/rooms.service.js";
import { registerPrisma } from "./plugins/prisma.js";

export const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;

function parseAllowedOrigins(corsOrigin: string): Set<string> {
  const origins = new Set<string>();
  for (const part of corsOrigin.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    try {
      origins.add(new URL(trimmed).origin.toLowerCase());
    } catch {
      origins.add(trimmed.toLowerCase());
    }
  }
  return origins;
}

export interface AuthRateLimitOptions {
  registerMaxPerIp?: number;
  loginMaxPerIp?: number;
  maxFailedLoginsPerEmail?: number;
  windowMs?: number;
}

export interface BuildAppOptions {
  env: Env;
  prisma?: PrismaClient;
  logger?: boolean;
  wsRequireOrigin?: boolean;
  authRateLimit?: AuthRateLimitOptions;
  collabSaveDebounceMs?: number;
  collabOptions?: Omit<CollabManagerOptions, "persistence" | "onError">;
  codeRunner?: CodeRunner;
  executionRateLimit?: { maxRequests: number; windowMs: number };
  executionConcurrency?: ConcurrencyLimiterOptions;
  codeReviewer?: CodeReviewer;
  reviewRateLimit?: { maxRequests: number; windowMs: number };
  reviewProtection?: ReviewServiceOptions;
  maxReviewOutputTokens?: number;
}

export async function buildApp(options: BuildAppOptions) {
  const {
    env,
    prisma,
    logger = env.NODE_ENV !== "test",
    wsRequireOrigin = env.NODE_ENV !== "test",
    authRateLimit,
    collabSaveDebounceMs,
    collabOptions,
    codeRunner,
    executionRateLimit,
    executionConcurrency,
    codeReviewer,
    reviewRateLimit,
    reviewProtection,
    maxReviewOutputTokens,
  } = options;

  const app = Fastify({ logger });

  app.decorateRequest("authUser", null);

  const allowedOrigins = parseAllowedOrigins(env.CORS_ORIGIN);

  await app.register(cors, {
    origin: Array.from(allowedOrigins),
    credentials: true,
  });

  await app.register(cookie);
  await app.register(websocket, {
    options: {
      maxPayload: MAX_WS_PAYLOAD_BYTES,
    },
  });

  let collabManager: CollabManager | null = null;
  let activeRunner: CodeRunner | null = null;
  registerPrisma(app, prisma, { autoDisconnect: false, databaseUrl: env.DATABASE_URL });

  app.addHook("onClose", async () => {
    if (collabManager) {
      await collabManager.closeAll();
    }
    if (activeRunner?.cleanupAll) {
      await activeRunner.cleanupAll();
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
    verifyAccess: async ({ roomId, fileId, userId, sessionId }) => {
      const [session, membership, file] = await Promise.all([
        sessionId
          ? app.prisma.session.findUnique({
              where: { id: sessionId },
              select: { expiresAt: true },
            })
          : Promise.resolve(null),
        app.prisma.roomMember.findUnique({
          where: { roomId_userId: { roomId, userId } },
          select: { role: true },
        }),
        app.prisma.file.findFirst({
          where: { id: fileId, roomId },
          select: { id: true },
        }),
      ]);

      if (sessionId && (!session || session.expiresAt <= new Date())) {
        return { status: "unauthorized" };
      }
      if (!membership) {
        return { status: "forbidden" };
      }
      if (!file) {
        return { status: "not_found" };
      }
      return { status: "ok", role: membership.role };
    },
    ...collabOptions,
    onError: (err, { fileId }) => {
      app.log.error({ err, fileId }, "Failed to persist collaborative document");
    },
  });

  const authWindowMs = authRateLimit?.windowMs ?? 15 * 60_000;
  const failedLoginLimiter = new SlidingWindowRateLimiter(
    authRateLimit?.maxFailedLoginsPerEmail ?? 5,
    authWindowMs
  );
  const registerIpLimiter = new SlidingWindowRateLimiter(
    authRateLimit?.registerMaxPerIp ?? 10,
    authWindowMs
  );
  const loginIpLimiter = new SlidingWindowRateLimiter(
    authRateLimit?.loginMaxPerIp ?? 20,
    authWindowMs
  );

  const authService = new AuthService(app.prisma, env.SESSION_TTL_DAYS, {
    onSessionRevoked: (sessionId) => collabManager.revokeSession(sessionId),
    failedLoginLimiter,
  });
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
      maxConcurrent: executionConcurrency?.maxConcurrent,
      onCleanupError: ({ containerName, attempts, lastError }) => {
        app.log.error(
          { containerName, attempts, lastError },
          "Failed to clean up sandbox Docker container"
        );
      },
    });
  activeRunner = runner;
  const rateLimiter = new SlidingWindowRateLimiter(
    executionRateLimit?.maxRequests ?? 10,
    executionRateLimit?.windowMs ?? 60_000
  );
  const executionConcurrencyLimiter = new ConcurrencyLimiter(
    executionConcurrency ?? {
      maxConcurrent: 4,
      maxQueueSize: 4,
      queueTimeoutMs: 10_000,
      maxConcurrentPerKey: 2,
    }
  );
  const executionService = new ExecutionService(
    roomsService,
    filesService,
    runner,
    rateLimiter,
    executionConcurrencyLimiter
  );

  const reviewer =
    codeReviewer ??
    new GeminiCodeReviewer({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      timeoutMs: env.REVIEW_TIMEOUT_MS,
      maxOutputTokens: maxReviewOutputTokens,
    });
  const reviewLimiter = new SlidingWindowRateLimiter(
    reviewRateLimit?.maxRequests ?? 5,
    reviewRateLimit?.windowMs ?? 60_000
  );
  const reviewService = new ReviewService(
    roomsService,
    filesService,
    reviewer,
    reviewLimiter,
    reviewProtection
  );

  await registerAuthRoutes(app, {
    authService,
    isProduction: env.NODE_ENV === "production",
    registerIpLimiter,
    loginIpLimiter,
  });
  await registerRoomsRoutes(app, { authService, roomsService });
  await registerFilesRoutes(app, { authService, filesService });
  await registerCollabRoutes(app, {
    authService,
    roomsService,
    collabManager,
    allowedOrigins,
    requireOrigin: wsRequireOrigin,
  });
  await registerExecutionRoutes(app, { authService, executionService });
  await registerReviewRoutes(app, { authService, reviewService });

  return app;
}
