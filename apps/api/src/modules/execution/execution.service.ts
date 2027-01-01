import type { ExecuteCodeInput } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import type { FilesService } from "../files/files.service.js";
import type { RoomsService } from "../rooms/rooms.service.js";
import type { CodeRunner, ExecutionResult } from "./docker.runner.js";
import {
  ConcurrencyLimitError,
  ConcurrencyLimiter,
  type SlidingWindowRateLimiter,
} from "./rate-limiter.js";

const DEFAULT_EXECUTION_MAX_CONCURRENT = 4;
const DEFAULT_EXECUTION_MAX_QUEUE = 4;
const DEFAULT_EXECUTION_QUEUE_TIMEOUT_MS = 10_000;
const DEFAULT_EXECUTION_MAX_PER_USER = 2;

export class ExecutionService {
  private readonly concurrencyLimiter: ConcurrencyLimiter;

  constructor(
    private readonly roomsService: RoomsService,
    private readonly filesService: FilesService,
    private readonly runner: CodeRunner,
    private readonly rateLimiter: SlidingWindowRateLimiter,
    concurrencyLimiter?: ConcurrencyLimiter
  ) {
    this.concurrencyLimiter =
      concurrencyLimiter ??
      new ConcurrencyLimiter({
        maxConcurrent: DEFAULT_EXECUTION_MAX_CONCURRENT,
        maxQueueSize: DEFAULT_EXECUTION_MAX_QUEUE,
        queueTimeoutMs: DEFAULT_EXECUTION_QUEUE_TIMEOUT_MS,
        maxConcurrentPerKey: DEFAULT_EXECUTION_MAX_PER_USER,
      });
  }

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

    let release: () => void;
    try {
      release = await this.concurrencyLimiter.acquire(userId);
    } catch (error) {
      if (error instanceof ConcurrencyLimitError) {
        if (error.reason === "per_key_limit") {
          throw new HttpError(
            429,
            "TOO_MANY_CONCURRENT_EXECUTIONS",
            "You already have the maximum number of code executions running"
          );
        }
        throw new HttpError(
          503,
          "EXECUTION_BUSY",
          "Sandbox execution capacity reached, please try again shortly"
        );
      }
      throw error;
    }

    try {
      const file = await this.filesService.getFile(roomId, userId, fileId);

      return await this.runner.execute({
        language: file.language,
        code: file.content,
        stdin: input.stdin,
      });
    } finally {
      release();
    }
  }
}
