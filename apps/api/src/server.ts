import { buildApp } from "./app.js";
import { loadEnv } from "./config/env.js";

async function start() {
  const env = loadEnv();
  const app = await buildApp({ env });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down server");
    await app.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: env.PORT, host: env.HOST });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
