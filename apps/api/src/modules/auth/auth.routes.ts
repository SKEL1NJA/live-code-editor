import type { FastifyInstance } from "fastify";
import { LoginSchema, RegisterSchema } from "@live-code-editor/shared";
import { parseOrThrow } from "../../lib/http-error.js";
import { createRequireAuth, getAuthUser, SESSION_COOKIE_NAME } from "./auth.guard.js";
import type { AuthService } from "./auth.service.js";

export interface AuthRoutesOptions {
  authService: AuthService;
  isProduction: boolean;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRoutesOptions
) {
  const { authService, isProduction } = options;
  const requireAuth = createRequireAuth(authService);

  const cookieOptions = (expires: Date) => ({
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction,
    path: "/",
    expires,
  });

  app.post("/api/auth/register", async (request, reply) => {
    const input = parseOrThrow(RegisterSchema, request.body);
    const { user, sessionToken, expiresAt } = await authService.register(input);
    reply.setCookie(SESSION_COOKIE_NAME, sessionToken, cookieOptions(expiresAt));
    return reply.status(201).send({ user });
  });

  app.post("/api/auth/login", async (request, reply) => {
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
