import type { ExecuteCodeInput } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import type { FilesService } from "../files/files.service.js";
import type { RoomsService } from "../rooms/rooms.service.js";
import type { CodeRunner, ExecutionResult } from "./docker.runner.js";
import type { SlidingWindowRateLimiter } from "./rate-limiter.js";

export class ExecutionService {
  constructor(
    private readonly roomsService: RoomsService,
    private readonly filesService: FilesService,
    private readonly runner: CodeRunner,
    private readonly rateLimiter: SlidingWindowRateLimiter
  ) {}

  async executeFile(
    roomId: string,
    fileId: string,
    userId: string,
    input: ExecuteCodeInput
  ): Promise<ExecutionResult> {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    if (!this.rateLimiter.consume(userId)) {
      throw new HttpError(429, "RATE_LIMITED", "Too many execution requests, try again shortly");
    }

    const file = await this.filesService.getFile(roomId, userId, fileId);

    return this.runner.execute({
      language: file.language,
      code: file.content,
      stdin: input.stdin,
    });
  }
}
