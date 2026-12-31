import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, extractSessionCookie, resetDatabase } from "./helpers.js";

describe("Auth API", () => {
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

  it("registers a user, sets an HttpOnly session cookie, and stores only the token hash", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "Alice@Example.com",
        password: "super-secure-password",
        displayName: "Alice",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe("alice@example.com");
    expect(body.user.displayName).toBe("Alice");
    expect(body.user.passwordHash).toBeUndefined();

    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const cookieHeader = extractSessionCookie(res.headers["set-cookie"]);
    const rawToken = cookieHeader.replace("session=", "");

    const sessions = await app.prisma.session.findMany();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).not.toBe(rawToken);

    const meRes = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookieHeader },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.id).toBe(body.user.id);
  });

  it("rejects duplicate emails and invalid payloads", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "bob@example.com",
        password: "password123",
        displayName: "Bob",
      },
    });
    expect(first.statusCode).toBe(201);

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "BOB@example.com",
        password: "password123",
        displayName: "Bob Two",
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error.code).toBe("EMAIL_TAKEN");

    const invalid = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "not-an-email",
        password: "short",
        displayName: "",
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("handles login, invalid credentials, forged cookies, and immediate logout revocation", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "carol@example.com",
        password: "password123",
        displayName: "Carol",
      },
    });

    const wrongPassword = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        email: "carol@example.com",
        password: "wrong-password",
      },
    });
    expect(wrongPassword.statusCode).toBe(401);

    const unknownUser = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        email: "nobody@example.com",
        password: "password123",
      },
    });
    expect(unknownUser.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: {
        email: "carol@example.com",
        password: "password123",
      },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookieHeader = extractSessionCookie(loginRes.headers["set-cookie"]);

    const forged = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: "session=forged-token-value" },
    });
    expect(forged.statusCode).toBe(401);

    const noCookie = await app.inject({
      method: "GET",
      url: "/api/auth/me",
    });
    expect(noCookie.statusCode).toBe(401);

    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: cookieHeader },
    });
    expect(logoutRes.statusCode).toBe(204);

    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookieHeader },
    });
    expect(afterLogout.statusCode).toBe(401);
  });
});
