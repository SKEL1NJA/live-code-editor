import { describe, expect, it, vi } from "vitest";
import type { CodeReviewResult } from "@live-code-editor/shared";
import {
  ConcurrencyLimiter,
  SlidingWindowRateLimiter,
} from "../src/modules/execution/rate-limiter.js";
import type { FilesService } from "../src/modules/files/files.service.js";
import {
  DEFAULT_MAX_REVIEW_OUTPUT_TOKENS,
  GeminiCodeReviewer,
  type CodeReviewer,
} from "../src/modules/review/gemini.reviewer.js";
import { ReviewService } from "../src/modules/review/review.service.js";
import type { RoomsService } from "../src/modules/rooms/rooms.service.js";

describe("AI review quota & concurrency protection (Finding 9)", () => {
  const roomId = "550e8400-e29b-41d4-a716-446655440001";
  const fileId = "550e8400-e29b-41d4-a716-446655440002";

  const fakeRoomsService = {
    requireMembership: async () => ({
      roomId,
      userId: "u",
      role: "EDITOR",
      joinedAt: new Date(),
    }),
  } as unknown as RoomsService;

  it("includes explicit maxOutputTokens in Gemini generationConfig", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ summary: "Clean.", comments: [] }) }],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const reviewer = new GeminiCodeReviewer({
      apiKey: "test-key",
      model: "gemini-2.5-flash",
      timeoutMs: 5000,
      fetchFn: fetchMock,
    });

    await reviewer.review({
      language: "javascript",
      fileName: "index.js",
      code: "const a = 1;\n",
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(init?.body)) as {
      generationConfig: { maxOutputTokens?: number };
    };
    expect(body.generationConfig.maxOutputTokens).toBe(DEFAULT_MAX_REVIEW_OUTPUT_TOKENS);
    expect(body.generationConfig.maxOutputTokens).toBeGreaterThan(0);
  });

  it("caches duplicate review requests and coalesces concurrent identical reviews", async () => {
    let currentCode = "const x = 1;\n";
    const filesService = {
      getFile: async () => ({
        id: fileId,
        roomId,
        name: "app.js",
        language: "javascript",
        content: currentCode,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    } as unknown as FilesService;

    const reviewSpy = vi.fn<CodeReviewer["review"]>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return {
        summary: "Looks good.",
        comments: [],
        model: "gemini-2.5-flash",
        durationMs: 25,
      };
    });

    const service = new ReviewService(
      fakeRoomsService,
      filesService,
      { review: reviewSpy },
      new SlidingWindowRateLimiter(50, 60_000)
    );

    // Concurrent identical requests from two different users coalesce into 1 upstream call
    const [r1, r2] = await Promise.all([
      service.reviewFile(roomId, fileId, "user-1"),
      service.reviewFile(roomId, fileId, "user-2"),
    ]);
    expect(r1.summary).toBe("Looks good.");
    expect(r2.summary).toBe("Looks good.");
    expect(reviewSpy).toHaveBeenCalledTimes(1);

    // Subsequent identical request hits TTL cache
    const r3 = await service.reviewFile(roomId, fileId, "user-3");
    expect(r3.summary).toBe("Looks good.");
    expect(reviewSpy).toHaveBeenCalledTimes(1);

    // Modified file content misses cache and calls upstream again
    currentCode = "const x = 2;\n";
    await service.reviewFile(roomId, fileId, "user-1");
    expect(reviewSpy).toHaveBeenCalledTimes(2);
  });

  it("enforces global usage budget across distinct users", async () => {
    let counter = 0;
    const filesService = {
      getFile: async () => {
        counter += 1;
        return {
          id: fileId,
          roomId,
          name: "app.js",
          language: "javascript",
          content: `const v = ${counter};\n`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      },
    } as unknown as FilesService;

    const reviewer: CodeReviewer = {
      review: async (): Promise<CodeReviewResult> => ({
        summary: "OK",
        comments: [],
        model: "mock",
        durationMs: 5,
      }),
    };

    const service = new ReviewService(
      fakeRoomsService,
      filesService,
      reviewer,
      new SlidingWindowRateLimiter(10, 60_000),
      {
        globalMinuteBudget: new SlidingWindowRateLimiter(2, 60_000),
        globalDailyBudget: new SlidingWindowRateLimiter(100, 86_400_000),
      }
    );

    await service.reviewFile(roomId, fileId, "user-1");
    await service.reviewFile(roomId, fileId, "user-2");

    await expect(service.reviewFile(roomId, fileId, "user-3")).rejects.toMatchObject({
      statusCode: 429,
      code: "REVIEW_BUDGET_EXCEEDED",
    });
  });

  it("enforces global concurrency limits on simultaneous uncached reviews", async () => {
    let counter = 0;
    const filesService = {
      getFile: async () => {
        counter += 1;
        return {
          id: fileId,
          roomId,
          name: "app.js",
          language: "javascript",
          content: `const n = ${counter};\n`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      },
    } as unknown as FilesService;

    const pending: Array<() => void> = [];
    const reviewer: CodeReviewer = {
      review: async () => {
        await new Promise<void>((resolve) => pending.push(resolve));
        return { summary: "OK", comments: [], model: "mock", durationMs: 10 };
      },
    };

    const service = new ReviewService(
      fakeRoomsService,
      filesService,
      reviewer,
      new SlidingWindowRateLimiter(50, 60_000),
      {
        concurrencyLimiter: new ConcurrencyLimiter({
          maxConcurrent: 1,
          maxQueueSize: 0,
          maxConcurrentPerKey: 1,
        }),
      }
    );

    const p1 = service.reviewFile(roomId, fileId, "user-1");
    await new Promise((resolve) => setTimeout(resolve, 15));

    await expect(service.reviewFile(roomId, fileId, "user-2")).rejects.toMatchObject({
      statusCode: 503,
      code: "REVIEW_BUSY",
    });

    pending.shift()?.();
    await p1;
  });
});
