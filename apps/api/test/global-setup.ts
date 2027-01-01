import { loadRepoEnvForTestGuard, resolveTestDatabaseUrl } from "./db-guard.js";

export default function globalSetup() {
  loadRepoEnvForTestGuard();
  resolveTestDatabaseUrl(process.env);
}
