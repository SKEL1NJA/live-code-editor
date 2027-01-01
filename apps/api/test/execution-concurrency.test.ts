import { describe, expect, it } from "vitest";
import { HttpError } from "../src/lib/http-error.js";
import type { CodeRunner, ExecutionResult } from "../src/modules/execution/docker.runner.js";
import { ExecutionService } from "../src/modules/execution/execution.service.js";
import {
  ConcurrencyLimiter,
  SlidingWindowRateLimiter,
} from "../src/modules/execution/rate-limiter.js";
import type { FilesService } from "../src/modules/files/files.service.js";
import type { RoomsService } from "../src/modules/rooms/rooms.service.js";

function createDeferredRunner() {
  let active = 0;
  let peakActive = 0;
  const pending: Array<() => void> = [];

  const runner: CodeRunner = {
    async execute(): Promise<ExecutionResult> {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await new Promise<void>((resolve) => {
        pending.push(resolve);
      });
      active -= 1;
      return {
        stdout: "ok\n",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        durationMs: 10,
      };
    },
  };

  return {
    runner,
    getPeakActive: () => peakActive,
    getPendingCount: () => pending.length,
    releaseNext: () => {
      const next = pending.shift();
      next?.();
    },
    releaseAll: () => {
      while (pending.length > 0) {
        pending.shift()?.();
      }
    },
  };
}

describe("Sandbox execution concurrency limits (Finding 4)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";

  const fakeRoomsService = {
    requireMembership: async () => ({ roomId, userId: "u", role: "EDITOR", joinedAt: new Date() }),
  } as unknown as RoomsService;

  const fakeFilesService = {
    getFile: async () => ({
      id: fileId,
      roomId,
      name: "main.js",
      language: "javascript",
      content: "console.log('hi')",
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
  } as unknown as FilesService;

  it("caps simultaneous executions globally, queues up to maxQueueSize, and rejects overflow", async () => {
    const deferred = createDeferredRunner();
    const concurrency = new ConcurrencyLimiter({
      maxConcurrent: 2,
      maxQueueSize: 1,
      maxConcurrentPerKey: 2,
    });
    const service = new ExecutionService(
      fakeRoomsService,
      fakeFilesService,
      deferred.runner,
      new SlidingWindowRateLimiter(100, 60_000),
      concurrency
    );

    const p1 = service.executeFile(roomId, fileId, "user-1", {});
    const p2 = service.executeFile(roomId, fileId, "user-2", {});
    const p3 = service.executeFile(roomId, fileId, "user-3", {});

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(deferred.getPeakActive()).toBe(2);

    await expect(service.executeFile(roomId, fileId, "user-4", {})).rejects.toMatchObject({
      statusCode: 503,
      code: "EXECUTION_BUSY",
    } satisfies Partial<HttpError>);

    deferred.releaseNext();
    await p1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(deferred.getPeakActive()).toBe(2);

    deferred.releaseAll();
    await Promise.all([p2, p3]);
  });

  it("prevents a single user from exceeding maxConcurrentPerKey", async () => {
    const deferred = createDeferredRunner();
    const concurrency = new ConcurrencyLimiter({
      maxConcurrent: 4,
      maxQueueSize: 4,
      maxConcurrentPerKey: 1,
    });
    const service = new ExecutionService(
      fakeRoomsService,
      fakeFilesService,
      deferred.runner,
      new SlidingWindowRateLimiter(100, 60_000),
      concurrency
    );

    const p1 = service.executeFile(roomId, fileId, "user-1", {});
    await new Promise((resolve) => setTimeout(resolve, 10));

    await expect(service.executeFile(roomId, fileId, "user-1", {})).rejects.toMatchObject({
      statusCode: 429,
    } satisfies Partial<HttpError>);

    deferred.releaseAll();
    await p1;
  });
});
