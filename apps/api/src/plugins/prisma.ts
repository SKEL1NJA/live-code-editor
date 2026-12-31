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
  options: { autoDisconnect?: boolean } = {}
) {
  const prisma = prismaClient ?? new PrismaClient();
  app.decorate("prisma", prisma);

  if (options.autoDisconnect !== false) {
    app.addHook("onClose", async () => {
      await prisma.$disconnect();
    });
  }
}
