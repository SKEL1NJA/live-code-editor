import type { FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../../lib/http-error.js";
import type { AuthService, AuthUser } from "./auth.service.js";

export const SESSION_COOKIE_NAME = "session";

declare module "fastify" {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

export function createRequireAuth(authService: AuthService) {
  return async function requireAuth(request: FastifyRequest, _reply: FastifyReply) {
    const token = request.cookies[SESSION_COOKIE_NAME];
    const user = await authService.getSessionUser(token);
    if (!user) {
      throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
    }
    request.authUser = user;
  };
}

export function getAuthUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
  }
  return request.authUser;
}
