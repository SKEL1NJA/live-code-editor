import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { resolveTestDatabaseUrl } from "./db-guard.js";
import { registerUser, resetDatabase } from "./helpers.js";

function attemptWsUpgrade(
  url: string,
  headers: Record<string, string>
): Promise<{ ok: true; ws: WebSocket } | { ok: false; statusCode: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve({ ok: true, ws }));
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      resolve({ ok: false, statusCode: res.statusCode ?? 0 });
    });
    ws.once("error", (err) => reject(err));
  });
}

describe("WebSocket Origin validation (Finding 13)", () => {
  const openApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (openApps.length > 0) {
      await openApps.pop()?.close();
    }
  });

  async function startOriginTestApp(wsRequireOrigin?: boolean) {
    const env = loadEnv({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: resolveTestDatabaseUrl(process.env),
      CORS_ORIGIN: "http://localhost:5173",
    });
    const app = await buildApp({
      env,
      logger: false,
      ...(wsRequireOrigin !== undefined ? { wsRequireOrigin } : {}),
    });
    await app.ready();
    openApps.push(app);

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBaseUrl = address.replace("http://", "ws://");

    await resetDatabase(app);
    const owner = await registerUser(app, {
      email: "origin-owner@example.com",
      password: "password123",
      displayName: "OriginOwner",
    });
    const roomRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Origin Room" },
    });
    const roomId = roomRes.json().room.id as string;

    const fileRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie: owner.cookie },
      payload: { name: "index.js", language: "javascript", content: "const ok = true;" },
    });
    const fileId = fileRes.json().file.id as string;

    return {
      wsUrl: `${wsBaseUrl}/ws/rooms/${roomId}/files/${fileId}`,
      cookie: owner.cookie,
    };
  }

  it("rejects cross-origin and null-origin WebSocket upgrades even with a valid session cookie", async () => {
    const { wsUrl, cookie } = await startOriginTestApp();

    const crossOrigin = await attemptWsUpgrade(wsUrl, {
      cookie,
      origin: "https://evil.example.com",
    });
    expect(crossOrigin).toEqual({ ok: false, statusCode: 403 });

    const nullOrigin = await attemptWsUpgrade(wsUrl, {
      cookie,
      origin: "null",
    });
    expect(nullOrigin).toEqual({ ok: false, statusCode: 403 });

    const allowedOrigin = await attemptWsUpgrade(wsUrl, {
      cookie,
      origin: "http://localhost:5173",
    });
    expect(allowedOrigin.ok).toBe(true);
    if (allowedOrigin.ok) {
      allowedOrigin.ws.close();
    }
  });

  it("rejects WebSocket upgrades without an Origin header when wsRequireOrigin is enabled", async () => {
    const { wsUrl, cookie } = await startOriginTestApp(true);

    const missingOrigin = await attemptWsUpgrade(wsUrl, { cookie });
    expect(missingOrigin).toEqual({ ok: false, statusCode: 403 });
  });
});
