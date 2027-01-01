import type { FastifyInstance } from "fastify";
import { buildApp, type AuthRateLimitOptions } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import type { CodeReviewer } from "../src/modules/review/gemini.reviewer.js";
import { loadRepoEnvForTestGuard, resolveTestDatabaseUrl } from "./db-guard.js";

loadRepoEnvForTestGuard();

export async function createTestApp(
  options: {
    authRateLimit?: AuthRateLimitOptions;
    collabSaveDebounceMs?: number;
    executionRateLimit?: { maxRequests: number; windowMs: number };
    executionTimeoutMs?: number;
    codeReviewer?: CodeReviewer;
    reviewRateLimit?: { maxRequests: number; windowMs: number };
  } = {}
): Promise<FastifyInstance> {
  const testDatabaseUrl = resolveTestDatabaseUrl(process.env);
  const env = loadEnv({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: testDatabaseUrl,
    ...(options.executionTimeoutMs !== undefined
      ? { EXECUTION_TIMEOUT_MS: String(options.executionTimeoutMs) }
      : {}),
  });
  const app = await buildApp({
    env,
    logger: false,
    authRateLimit: options.authRateLimit ?? {
      registerMaxPerIp: 200,
      loginMaxPerIp: 200,
      maxFailedLoginsPerEmail: 10,
      windowMs: 60_000,
    },
    collabSaveDebounceMs: options.collabSaveDebounceMs,
    executionRateLimit: options.executionRateLimit,
    codeReviewer: options.codeReviewer,
    reviewRateLimit: options.reviewRateLimit,
  });
  await app.ready();
  return app;
}

export async function resetDatabase(app: FastifyInstance) {
  resolveTestDatabaseUrl(process.env);
  await app.prisma.$transaction([
    app.prisma.file.deleteMany(),
    app.prisma.roomMember.deleteMany(),
    app.prisma.room.deleteMany(),
    app.prisma.session.deleteMany(),
    app.prisma.user.deleteMany(),
  ]);
}

export function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error("Expected Set-Cookie header");
  }
  const pair = raw.split(";")[0];
  if (!pair || !pair.startsWith("session=")) {
    throw new Error(`Unexpected Set-Cookie header: ${raw}`);
  }
  return pair;
}

export async function registerUser(
  app: FastifyInstance,
  input: { email: string; password: string; displayName: string }
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: input,
  });

  if (res.statusCode !== 201) {
    throw new Error(`Failed to register user: ${res.statusCode} ${res.body}`);
  }

  const cookie = extractSessionCookie(res.headers["set-cookie"]);
  const body = res.json<{ user: { id: string; email: string; displayName: string } }>();
  return { user: body.user, cookie };
}
