import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, resetDatabase } from "./helpers.js";

describe("Auth endpoint rate limiting and brute-force protection (Finding 14)", () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.close();
    }
  });

  it("rate limits repeated registration attempts from the same IP", async () => {
    const app = await createTestApp({
      authRateLimit: {
        registerMaxPerIp: 2,
        loginMaxPerIp: 20,
        maxFailedLoginsPerEmail: 5,
        windowMs: 60_000,
      },
    });
    apps.push(app);
    await resetDatabase(app);

    const r1 = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "u1@example.com", password: "password123", displayName: "U1" },
    });
    const r2 = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "u2@example.com", password: "password123", displayName: "U2" },
    });
    const r3 = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "u3@example.com", password: "password123", displayName: "U3" },
    });

    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);
    expect(r3.statusCode).toBe(429);
    expect(r3.json().error.code).toBe("RATE_LIMITED");
  });

  it("blocks brute-force password guessing per email even across rotating IPs", async () => {
    const app = await createTestApp({
      authRateLimit: {
        registerMaxPerIp: 20,
        loginMaxPerIp: 50,
        maxFailedLoginsPerEmail: 3,
        windowMs: 60_000,
      },
    });
    apps.push(app);
    await resetDatabase(app);

    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "victim@example.com", password: "correct-password", displayName: "Victim" },
    });
    await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "other@example.com", password: "other-password", displayName: "Other" },
    });

    for (let i = 1; i <= 3; i += 1) {
      const attempt = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        remoteAddress: `10.0.0.${i}`,
        payload: { email: "victim@example.com", password: `wrong-${i}` },
      });
      expect(attempt.statusCode).toBe(401);
    }

    const blocked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      remoteAddress: "10.0.0.99",
      payload: { email: "victim@example.com", password: "correct-password" },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe("TOO_MANY_LOGIN_ATTEMPTS");

    // Unrelated account can still log in normally
    const otherLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      remoteAddress: "10.0.0.100",
      payload: { email: "other@example.com", password: "other-password" },
    });
    expect(otherLogin.statusCode).toBe(200);
  });

  it("rate limits excessive login requests from a single IP", async () => {
    const app = await createTestApp({
      authRateLimit: {
        registerMaxPerIp: 20,
        loginMaxPerIp: 2,
        maxFailedLoginsPerEmail: 10,
        windowMs: 60_000,
      },
    });
    apps.push(app);
    await resetDatabase(app);

    const a1 = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "a@example.com", password: "password123" },
    });
    const a2 = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "b@example.com", password: "password123" },
    });
    const a3 = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "c@example.com", password: "password123" },
    });

    expect(a1.statusCode).toBe(401);
    expect(a2.statusCode).toBe(401);
    expect(a3.statusCode).toBe(429);
    expect(a3.json().error.code).toBe("RATE_LIMITED");
  });
});
