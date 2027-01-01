import type { FastifyInstance } from "fastify";
import { LoginSchema, RegisterSchema } from "@live-code-editor/shared";
import { HttpError, parseOrThrow } from "../../lib/http-error.js";
import { SlidingWindowRateLimiter } from "../execution/rate-limiter.js";
import { createRequireAuth, getAuthUser, SESSION_COOKIE_NAME } from "./auth.guard.js";
import type { AuthService } from "./auth.service.js";

const DEFAULT_REGISTER_MAX_PER_IP = 10;
const DEFAULT_LOGIN_MAX_PER_IP = 20;
const DEFAULT_AUTH_WINDOW_MS = 15 * 60 * 1000;

export interface AuthRoutesOptions {
  authService: AuthService;
  isProduction: boolean;
  registerIpLimiter?: SlidingWindowRateLimiter;
  loginIpLimiter?: SlidingWindowRateLimiter;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions
) {
  const { authService, isProduction } = options;
  const requireAuth = createRequireAuth(authService);
  const registerIpLimiter =
    options.registerIpLimiter ??
    new SlidingWindowRateLimiter(DEFAULT_REGISTER_MAX_PER_IP, DEFAULT_AUTH_WINDOW_MS);
  const loginIpLimiter =
    options.loginIpLimiter ??
    new SlidingWindowRateLimiter(DEFAULT_LOGIN_MAX_PER_IP, DEFAULT_AUTH_WINDOW_MS);

  const cookieOptions = (expires: Date) => ({
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction,
    path: "/",
    expires,
  });

  app.post("/api/auth/register", async (request, reply) => {
    if (!registerIpLimiter.consume(request.ip)) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many registration attempts, please try again later"
      );
    }
    const input = parseOrThrow(RegisterSchema, request.body);
    const { user, sessionToken, expiresAt } = await authService.register(input);
    reply.setCookie(SESSION_COOKIE_NAME, sessionToken, cookieOptions(expiresAt));
    return reply.status(201).send({ user });
  });

  app.post("/api/auth/login", async (request, reply) => {
    if (!loginIpLimiter.consume(request.ip)) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many login attempts, please try again later"
      );
    }
    const input = parseOrThrow(LoginSchema, request.body);
    const { user, sessionToken, expiresAt } = await authService.login(input);
    reply.setCookie(SESSION_COOKIE_NAME, sessionToken, cookieOptions(expiresAt));
    return reply.status(200).send({ user });
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    await authService.logout(token);
    reply.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
      path: "/",
    });
    return reply.status(204).send();
  });

  app.get("/api/auth/me", { preHandler: [requireAuth] }, async (request) => {
    return { user: getAuthUser(request) };
  });
}
