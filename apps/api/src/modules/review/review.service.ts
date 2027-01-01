import { createHash } from "node:crypto";
import type { CodeReviewResult } from "@live-code-editor/shared";
import { HttpError } from "../../lib/http-error.js";
import {
  ConcurrencyLimitError,
  ConcurrencyLimiter,
  SlidingWindowRateLimiter,
} from "../execution/rate-limiter.js";
import type { FilesService } from "../files/files.service.js";
import type { RoomsService } from "../rooms/rooms.service.js";
import { MAX_REVIEW_CODE_CHARS, type CodeReviewer } from "./gemini.reviewer.js";

const DEFAULT_GLOBAL_REVIEWS_PER_MINUTE = 30;
const DEFAULT_GLOBAL_REVIEWS_PER_DAY = 500;
const DEFAULT_REVIEW_MAX_CONCURRENT = 3;
const DEFAULT_REVIEW_MAX_QUEUE = 6;
const DEFAULT_REVIEW_QUEUE_TIMEOUT_MS = 15_000;
const DEFAULT_REVIEW_MAX_PER_USER = 1;
const DEFAULT_CACHE_TTL_MS = 10 * 60_000;
const DEFAULT_CACHE_MAX_ENTRIES = 100;

export interface ReviewServiceOptions {
  globalMinuteBudget?: SlidingWindowRateLimiter;
  globalDailyBudget?: SlidingWindowRateLimiter;
  concurrencyLimiter?: ConcurrencyLimiter;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
}

interface CachedReviewEntry {
  result: CodeReviewResult;
  expiresAt: number;
}

function cloneReviewResult(result: CodeReviewResult): CodeReviewResult {
  return {
    ...result,
    comments: result.comments.map((comment) => ({ ...comment })),
  };
}

function computeReviewCacheKey(language: string, fileName: string, code: string): string {
  return createHash("sha256")
    .update(language)
    .update("\0")
    .update(fileName)
    .update("\0")
    .update(code)
    .digest("hex");
}

export class ReviewService {
  private readonly globalMinuteBudget: SlidingWindowRateLimiter;
  private readonly globalDailyBudget: SlidingWindowRateLimiter;
  private readonly concurrencyLimiter: ConcurrencyLimiter;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly cache = new Map<string, CachedReviewEntry>();
  private readonly inFlight = new Map<string, Promise<CodeReviewResult>>();

  constructor(
    private readonly roomsService: RoomsService,
    private readonly filesService: FilesService,
    private readonly reviewer: CodeReviewer,
    private readonly rateLimiter: SlidingWindowRateLimiter,
    options: ReviewServiceOptions = {}
  ) {
    this.globalMinuteBudget =
      options.globalMinuteBudget ??
      new SlidingWindowRateLimiter(DEFAULT_GLOBAL_REVIEWS_PER_MINUTE, 60_000);
    this.globalDailyBudget =
      options.globalDailyBudget ??
      new SlidingWindowRateLimiter(DEFAULT_GLOBAL_REVIEWS_PER_DAY, 24 * 60 * 60 * 1000);
    this.concurrencyLimiter =
      options.concurrencyLimiter ??
      new ConcurrencyLimiter({
        maxConcurrent: DEFAULT_REVIEW_MAX_CONCURRENT,
        maxQueueSize: DEFAULT_REVIEW_MAX_QUEUE,
        queueTimeoutMs: DEFAULT_REVIEW_QUEUE_TIMEOUT_MS,
        maxConcurrentPerKey: DEFAULT_REVIEW_MAX_PER_USER,
      });
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.cacheMaxEntries = Math.max(0, options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES);
  }

  async reviewFile(
    roomId: string,
    fileId: string,
    userId: string
  ): Promise<CodeReviewResult> {
    await this.roomsService.requireMembership(roomId, userId, ["OWNER", "EDITOR"]);

    if (!this.rateLimiter.consume(userId)) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many code review requests, try again shortly"
      );
    }

    const file = await this.filesService.getFile(roomId, userId, fileId);

    if (file.content.trim().length === 0) {
      return {
        summary: "The file is empty, so there is nothing to review.",
        comments: [],
        model: "none",
        durationMs: 0,
      };
    }

    if (file.content.length > MAX_REVIEW_CODE_CHARS) {
      throw new HttpError(
        413,
        "CODE_TOO_LARGE",
        `File exceeds the ${MAX_REVIEW_CODE_CHARS.toLocaleString()} character limit for code review.`
      );
    }

    const cacheKey = computeReviewCacheKey(file.language, file.name, file.content);
    const cached = this.getCachedResult(cacheKey);
    if (cached) {
      return cloneReviewResult(cached);
    }

    const existingInFlight = this.inFlight.get(cacheKey);
    if (existingInFlight) {
      return cloneReviewResult(await existingInFlight);
    }

    const reviewPromise = (async () => {
      try {
        if (
          !this.globalMinuteBudget.consume("global") ||
          !this.globalDailyBudget.consume("global")
        ) {
          throw new HttpError(
            429,
            "REVIEW_BUDGET_EXCEEDED",
            "Global AI review quota reached, please try again later"
          );
        }

        let release: () => void;
        try {
          release = await this.concurrencyLimiter.acquire(userId);
        } catch (error) {
          if (error instanceof ConcurrencyLimitError) {
            if (error.reason === "per_key_limit") {
              throw new HttpError(
                429,
                "TOO_MANY_CONCURRENT_REVIEWS",
                "You already have an AI code review in progress"
              );
            }
            throw new HttpError(
              503,
              "REVIEW_BUSY",
              "AI code review service is busy, please try again shortly"
            );
          }
          throw error;
        }

        try {
          const result = await this.reviewer.review({
            language: file.language,
            fileName: file.name,
            code: file.content,
          });
          this.setCachedResult(cacheKey, result);
          return result;
        } finally {
          release();
        }
      } finally {
        this.inFlight.delete(cacheKey);
      }
    })();

    this.inFlight.set(cacheKey, reviewPromise);
    return cloneReviewResult(await reviewPromise);
  }

  private getCachedResult(key: string): CodeReviewResult | null {
    if (this.cacheTtlMs <= 0 || this.cacheMaxEntries <= 0) {
      return null;
    }
    const entry = this.cache.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    // Refresh insertion order for LRU eviction
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.result;
  }

  private setCachedResult(key: string, result: CodeReviewResult) {
    if (this.cacheTtlMs <= 0 || this.cacheMaxEntries <= 0) {
      return;
    }
    const now = Date.now();
    for (const [existingKey, entry] of this.cache) {
      if (entry.expiresAt <= now) {
        this.cache.delete(existingKey);
      }
    }
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    while (this.cache.size >= this.cacheMaxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      result: cloneReviewResult(result),
      expiresAt: now + this.cacheTtlMs,
    });
  }
}
