import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "../../..");

describe("PostgreSQL configuration hardening (Finding 10)", () => {
  it("binds PostgreSQL container port strictly to 127.0.0.1 in docker-compose.yml", () => {
    const compose = fs.readFileSync(
      path.join(repoRoot, "docker", "docker-compose.yml"),
      "utf8"
    );

    expect(compose).toContain("127.0.0.1:");
    expect(compose).not.toMatch(/-\s*["']?\d+:5432["']?/);
  });

  it("requires POSTGRES_PASSWORD via env expansion instead of hardcoded default in docker-compose.yml", () => {
    const compose = fs.readFileSync(
      path.join(repoRoot, "docker", "docker-compose.yml"),
      "utf8"
    );

    expect(compose).not.toMatch(/POSTGRES_PASSWORD:\s*postgres\b/);
    expect(compose).toMatch(/POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?/);
  });

  it("does not ship postgres:postgres default credentials in .env.example", () => {
    const envExample = fs.readFileSync(path.join(repoRoot, ".env.example"), "utf8");

    expect(envExample).not.toContain("postgres:postgres@");
    expect(envExample).toContain("POSTGRES_PASSWORD=");
  });

  it("rejects weak default or placeholder database passwords in production", () => {
    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5433/live_code_editor",
        CORS_ORIGIN: "https://editor.example.com",
      })
    ).toThrow(/password/i);

    expect(() =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://lce_app:CHANGE_ME_GENERATE_STRONG_PASSWORD@127.0.0.1:5433/live_code_editor",
        CORS_ORIGIN: "https://editor.example.com",
      })
    ).toThrow(/password/i);
  });
});
