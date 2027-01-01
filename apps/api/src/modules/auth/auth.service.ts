import { Prisma, type PrismaClient } from "@prisma/client";
import type { LoginInput, RegisterInput } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "./crypto.js";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

export interface AuthResult {
  user: AuthUser;
  sessionToken: string;
  expiresAt: Date;
}

export interface SessionInfo {
  sessionId: string;
  user: AuthUser;
  expiresAt: Date;
}

export interface AuthServiceHooks {
  onSessionRevoked?: (sessionId: string) => void;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sessionTtlDays: number,
    private readonly hooks: AuthServiceHooks = {}
  ) {}

  async register(input: RegisterInput): Promise<AuthResult> {
    const passwordHash = await hashPassword(input.password);

    let user: AuthUser;
    try {
      user = await this.prisma.user.create({
        data: {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          createdAt: true,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "EMAIL_TAKEN", "An account with this email already exists");
      }
      throw error;
    }

    const { sessionToken, expiresAt } = await this.createSession(user.id);
    return { user, sessionToken, expiresAt };
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const found = await this.prisma.user.findUnique({
      where: { email: input.email },
    });

    if (!found) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const valid = await verifyPassword(input.password, found.passwordHash);
    if (!valid) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const { sessionToken, expiresAt } = await this.createSession(found.id);
    return {
      user: {
        id: found.id,
        email: found.email,
        displayName: found.displayName,
        createdAt: found.createdAt,
      },
      sessionToken,
      expiresAt,
    };
  }

  async logout(sessionToken: string | undefined): Promise<void> {
    if (!sessionToken) {
      return;
    }
    const tokenHash = hashSessionToken(sessionToken);
    await this.prisma.session.deleteMany({ where: { id: tokenHash } });
    this.hooks.onSessionRevoked?.(tokenHash);
  }

  async getSessionInfo(sessionToken: string | undefined): Promise<SessionInfo | null> {
    if (!sessionToken) {
      return null;
    }
    const tokenHash = hashSessionToken(sessionToken);
    const session = await this.prisma.session.findUnique({
      where: { id: tokenHash },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            createdAt: true,
          },
        },
      },
    });

    if (!session) {
      return null;
    }

    if (session.expiresAt <= new Date()) {
      await this.prisma.session.deleteMany({ where: { id: tokenHash } });
      this.hooks.onSessionRevoked?.(tokenHash);
      return null;
    }

    return {
      sessionId: tokenHash,
      user: session.user,
      expiresAt: session.expiresAt,
    };
  }

  async getSessionUser(sessionToken: string | undefined): Promise<AuthUser | null> {
    const info = await this.getSessionInfo(sessionToken);
    return info?.user ?? null;
  }

  private async createSession(userId: string) {
    const sessionToken = generateSessionToken();
    const tokenHash = hashSessionToken(sessionToken);
    const expiresAt = new Date(Date.now() + this.sessionTtlDays * MS_PER_DAY);

    await this.prisma.session.create({
      data: {
        id: tokenHash,
        userId,
        expiresAt,
      },
    });

    return { sessionToken, expiresAt };
  }
}
