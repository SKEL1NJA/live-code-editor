import { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
  }
}

export function registerPrisma(
  app: FastifyInstance,
  prismaClient?: PrismaClient,
  options: { autoDisconnect?: boolean; databaseUrl?: string } = {}
) {
  const prisma =
    prismaClient ??
    new PrismaClient(
      options.databaseUrl ? { datasources: { db: { url: options.databaseUrl } } } : undefined
    );
  app.decorate("prisma", prisma);

  if (options.autoDisconnect !== false) {
    app.addHook("onClose", async () => {
      await prisma.$disconnect();
    });
  }
}
