import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(currentDir, "..");
const repoRootEnv = path.resolve(apiRoot, "../../.env");

loadDotenv({ path: repoRootEnv, override: false });

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testDatabaseUrl) {
  console.error("TEST_DATABASE_URL is required for db:deploy:test.");
  process.exit(1);
}

let dbName = "";
try {
  dbName = decodeURIComponent(new URL(testDatabaseUrl).pathname.replace(/^\/+/, ""));
} catch {
  console.error("TEST_DATABASE_URL is not a valid URL.");
  process.exit(1);
}

if (!dbName.endsWith("_test")) {
  console.error(`Refusing to migrate "${dbName}": test database name must end with "_test".`);
  process.exit(1);
}

const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");

const result = spawnSync(process.execPath, [prismaCli, ...process.argv.slice(2)], {
  cwd: apiRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
  },
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
