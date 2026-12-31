import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AddMemberSchema,
  CreateRoomSchema,
  UpdateMemberRoleSchema,
  UuidSchema,
} from "@live-code-editor/shared";
import { parseOrThrow } from "../../lib/http-error.js";
import { createRequireAuth, getAuthUser } from "../auth/auth.guard.js";
import type { AuthService } from "../auth/auth.service.js";
import type { RoomsService } from "./rooms.service.js";

const RoomIdParamsSchema = z.object({
  roomId: UuidSchema,
});

const MemberParamsSchema = z.object({
  roomId: UuidSchema,
  userId: UuidSchema,
});

export interface RoomsRoutesOptions {
  authService: AuthService;
  roomsService: RoomsService;
}

export async function registerRoomsRoutes(
  app: FastifyInstance,
  options: RoomsRoutesOptions
) {
  const { authService, roomsService } = options;
  const requireAuth = createRequireAuth(authService);

  app.post("/api/rooms", { preHandler: [requireAuth] }, async (request, reply) => {
    const user = getAuthUser(request);
    const input = parseOrThrow(CreateRoomSchema, request.body);
    const room = await roomsService.createRoom(user.id, input);
    return reply.status(201).send({ room });
  });

  app.get("/api/rooms", { preHandler: [requireAuth] }, async (request) => {
    const user = getAuthUser(request);
    const rooms = await roomsService.listRooms(user.id);
    return { rooms };
  });

  app.get("/api/rooms/:roomId", { preHandler: [requireAuth] }, async (request) => {
    const user = getAuthUser(request);
    const { roomId } = parseOrThrow(RoomIdParamsSchema, request.params);
    const room = await roomsService.getRoom(roomId, user.id);
    return { room };
  });

  app.post("/api/rooms/:roomId/members", { preHandler: [requireAuth] }, async (request, reply) => {
    const user = getAuthUser(request);
    const { roomId } = parseOrThrow(RoomIdParamsSchema, request.params);
    const input = parseOrThrow(AddMemberSchema, request.body);
    const member = await roomsService.addMember(roomId, user.id, input);
    return reply.status(201).send({ member });
  });

  app.patch(
    "/api/rooms/:roomId/members/:userId",
    { preHandler: [requireAuth] },
    async (request) => {
      const user = getAuthUser(request);
      const { roomId, userId } = parseOrThrow(MemberParamsSchema, request.params);
      const input = parseOrThrow(UpdateMemberRoleSchema, request.body);
      const member = await roomsService.updateMemberRole(roomId, user.id, userId, input);
      return { member };
    }
  );

  app.delete(
    "/api/rooms/:roomId/members/:userId",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const user = getAuthUser(request);
      const { roomId, userId } = parseOrThrow(MemberParamsSchema, request.params);
      await roomsService.removeMember(roomId, user.id, userId);
      return reply.status(204).send();
    }
  );
}
