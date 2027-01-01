import { config as loadDotenv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootEnv = path.resolve(currentDir, "../../../.env");

function parseDatabaseTarget(url: string, label: string): { host: string; dbName: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${label} must use the postgres:// or postgresql:// protocol.`);
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (!dbName) {
    throw new Error(`${label} must include a database name.`);
  }

  return {
    host: parsed.host.toLowerCase(),
    dbName,
  };
}

export function loadRepoEnvForTestGuard() {
  loadDotenv({ path: repoRootEnv, override: false });
}

export function assertSafeTestDatabaseUrl(
  testDatabaseUrl: string | undefined,
  devDatabaseUrl?: string
): string {
  const trimmedTestUrl = testDatabaseUrl?.trim();
  if (!trimmedTestUrl) {
    throw new Error(
      "Refusing to run API tests: TEST_DATABASE_URL is not set. Point TEST_DATABASE_URL to a dedicated database whose name ends with _test."
    );
  }

  const testTarget = parseDatabaseTarget(trimmedTestUrl, "TEST_DATABASE_URL");
  if (!testTarget.dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to run API tests: database "${testTarget.dbName}" must end with "_test" to protect development and production data.`
    );
  }

  const trimmedDevUrl = devDatabaseUrl?.trim();
  if (trimmedDevUrl) {
    const devTarget = parseDatabaseTarget(trimmedDevUrl, "DATABASE_URL");
    if (testTarget.host === devTarget.host && testTarget.dbName === devTarget.dbName) {
      throw new Error(
        `Refusing to run API tests: TEST_DATABASE_URL points to the same database ("${testTarget.dbName}") as DATABASE_URL.`
      );
    }
  }

  return trimmedTestUrl;
}

export function resolveTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return assertSafeTestDatabaseUrl(env.TEST_DATABASE_URL, env.DATABASE_URL);
}
