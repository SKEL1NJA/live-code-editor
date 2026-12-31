import type { PrismaClient } from "@prisma/client";

export interface PersistedFileState {
  content: string;
  yjsState: Uint8Array | null;
}

export interface CollabPersistence {
  loadFileState(fileId: string): Promise<PersistedFileState | null>;
  saveFileState(fileId: string, content: string, yjsState: Uint8Array): Promise<void>;
}

export class PrismaCollabPersistence implements CollabPersistence {
  constructor(private readonly prisma: PrismaClient) {}

  async loadFileState(fileId: string): Promise<PersistedFileState | null> {
    const file = await this.prisma.file.findUnique({
      where: { id: fileId },
      select: {
        content: true,
        yjsState: true,
      },
    });

    if (!file) {
      return null;
    }

    return {
      content: file.content,
      yjsState: file.yjsState ? new Uint8Array(file.yjsState) : null,
    };
  }

  async saveFileState(fileId: string, content: string, yjsState: Uint8Array): Promise<void> {
    await this.prisma.file.updateMany({
      where: { id: fileId },
      data: {
        content,
        yjsState: Buffer.from(yjsState),
      },
    });
  }
}
