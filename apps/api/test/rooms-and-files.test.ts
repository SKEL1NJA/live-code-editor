import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, registerUser, resetDatabase } from "./helpers.js";

describe("Rooms, Roles, and Files API", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it("enforces room membership and OWNER / EDITOR / VIEWER permissions", async () => {
    const owner = await registerUser(app, {
      email: "owner@example.com",
      password: "password123",
      displayName: "Owner",
    });
    const editor = await registerUser(app, {
      email: "editor@example.com",
      password: "password123",
      displayName: "Editor",
    });
    const viewer = await registerUser(app, {
      email: "viewer@example.com",
      password: "password123",
      displayName: "Viewer",
    });
    const outsider = await registerUser(app, {
      email: "outsider@example.com",
      password: "password123",
      displayName: "Outsider",
    });

    const unauthRooms = await app.inject({ method: "GET", url: "/api/rooms" });
    expect(unauthRooms.statusCode).toBe(401);

    const createRoomRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Algorithms Prep" },
    });
    expect(createRoomRes.statusCode).toBe(201);
    const roomId = createRoomRes.json().room.id as string;
    expect(createRoomRes.json().room.role).toBe("OWNER");

    const addEditorRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: editor.user.email, role: "EDITOR" },
    });
    expect(addEditorRes.statusCode).toBe(201);

    const addViewerRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: viewer.user.email, role: "VIEWER" },
    });
    expect(addViewerRes.statusCode).toBe(201);

    const outsiderGetRoom = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomId}`,
      headers: { cookie: outsider.cookie },
    });
    expect(outsiderGetRoom.statusCode).toBe(403);

    const editorInviteOutsider = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: editor.cookie },
      payload: { email: outsider.user.email, role: "VIEWER" },
    });
    expect(editorInviteOutsider.statusCode).toBe(403);

    const viewerCreateFile = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: viewer.cookie },
      payload: { name: "main.py", language: "python" },
    });
    expect(viewerCreateFile.statusCode).toBe(403);

    const editorCreateFile = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: editor.cookie },
      payload: {
        name: "main.cpp",
        language: "cpp",
        content: "#include <iostream>\nint main() { return 0; }",
      },
    });
    expect(editorCreateFile.statusCode).toBe(201);
    const fileId = editorCreateFile.json().file.id as string;

    const viewerReadFile = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomId}/files/${fileId}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerReadFile.statusCode).toBe(200);
    expect(viewerReadFile.json().file.name).toBe("main.cpp");

    const viewerRenameFile = await app.inject({
      method: "PATCH",
      url: `/api/rooms/${roomId}/files/${fileId}`,
      headers: { cookie: viewer.cookie },
      payload: { name: "hacked.cpp" },
    });
    expect(viewerRenameFile.statusCode).toBe(403);

    const viewerDeleteFile = await app.inject({
      method: "DELETE",
      url: `/api/rooms/${roomId}/files/${fileId}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerDeleteFile.statusCode).toBe(403);

    const outsiderReadFile = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomId}/files/${fileId}`,
      headers: { cookie: outsider.cookie },
    });
    expect(outsiderReadFile.statusCode).toBe(403);

    const downgradeEditor = await app.inject({
      method: "PATCH",
      url: `/api/rooms/${roomId}/members/${editor.user.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "VIEWER" },
    });
    expect(downgradeEditor.statusCode).toBe(200);
    expect(downgradeEditor.json().member.role).toBe("VIEWER");

    const downgradedCreate = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: editor.cookie },
      payload: { name: "Main.java", language: "java" },
    });
    expect(downgradedCreate.statusCode).toBe(403);

    const ownerDemoteSelf = await app.inject({
      method: "PATCH",
      url: `/api/rooms/${roomId}/members/${owner.user.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "EDITOR" },
    });
    expect(ownerDemoteSelf.statusCode).toBe(400);

    const viewerLeave = await app.inject({
      method: "DELETE",
      url: `/api/rooms/${roomId}/members/${viewer.user.id}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerLeave.statusCode).toBe(204);

    const viewerAfterLeave = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomId}`,
      headers: { cookie: viewer.cookie },
    });
    expect(viewerAfterLeave.statusCode).toBe(403);
  });

  it("blocks cross-room file access, path traversal filenames, and invalid UUIDs", async () => {
    const owner = await registerUser(app, {
      email: "owner2@example.com",
      password: "password123",
      displayName: "Owner 2",
    });

    const roomARes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Room A" },
    });
    const roomAId = roomARes.json().room.id as string;

    const roomBRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Room B" },
    });
    const roomBId = roomBRes.json().room.id as string;

    const fileInARes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomAId}/files`,
      headers: { cookie: owner.cookie },
      payload: { name: "index.js", language: "javascript" },
    });
    expect(fileInARes.statusCode).toBe(201);
    const fileAId = fileInARes.json().file.id as string;

    const crossRoomRead = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomBId}/files/${fileAId}`,
      headers: { cookie: owner.cookie },
    });
    expect(crossRoomRead.statusCode).toBe(404);

    const traversalFile = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomAId}/files`,
      headers: { cookie: owner.cookie },
      payload: { name: "../escape.py", language: "python" },
    });
    expect(traversalFile.statusCode).toBe(400);

    const badUuid = await app.inject({
      method: "GET",
      url: "/api/rooms/not-a-uuid",
      headers: { cookie: owner.cookie },
    });
    expect(badUuid.statusCode).toBe(400);
  });
});
