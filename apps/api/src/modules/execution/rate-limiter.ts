export class SlidingWindowRateLimiter {
  private readonly timestamps = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  isBlocked(key: string): boolean {
    const cutoff = Date.now() - this.windowMs;
    const recent = (this.timestamps.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.timestamps.delete(key);
      return false;
    }
    this.timestamps.set(key, recent);
    return recent.length >= this.maxRequests;
  }

  reset(key: string): void {
    this.timestamps.delete(key);
  }

  consume(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const recent = (this.timestamps.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      this.timestamps.set(key, recent);
      return false;
    }

    recent.push(now);
    this.timestamps.set(key, recent);
    return true;
  }
}

export type ConcurrencyLimitReason = "full" | "timeout" | "per_key_limit";

export class ConcurrencyLimitError extends Error {
  constructor(
    public readonly reason: ConcurrencyLimitReason,
    message: string
  ) {
    super(message);
    this.name = "ConcurrencyLimitError";
  }
}

export interface ConcurrencyLimiterOptions {
  maxConcurrent: number;
  maxQueueSize?: number;
  queueTimeoutMs?: number;
  maxConcurrentPerKey?: number;
}

interface QueuedWaiter {
  key?: string;
  timer: NodeJS.Timeout | null;
  grant: () => void;
}

export class ConcurrencyLimiter {
  private readonly maxConcurrent: number;
  private readonly maxQueueSize: number;
  private readonly queueTimeoutMs: number;
  private readonly maxConcurrentPerKey?: number;
  private activeCount = 0;
  private readonly queue: QueuedWaiter[] = [];
  private readonly heldOrQueuedByKey = new Map<string, number>();

  constructor(options: ConcurrencyLimiterOptions) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent);
    this.maxQueueSize = Math.max(0, options.maxQueueSize ?? 0);
    this.queueTimeoutMs = Math.max(1, options.queueTimeoutMs ?? 10_000);
    this.maxConcurrentPerKey =
      options.maxConcurrentPerKey !== undefined
        ? Math.max(1, options.maxConcurrentPerKey)
        : undefined;
  }

  async acquire(key?: string): Promise<() => void> {
    if (key !== undefined && this.maxConcurrentPerKey !== undefined) {
      const current = this.heldOrQueuedByKey.get(key) ?? 0;
      if (current >= this.maxConcurrentPerKey) {
        throw new ConcurrencyLimitError(
          "per_key_limit",
          "Too many concurrent requests for this user"
        );
      }
    }

    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      this.incrementKey(key);
      return this.createRelease(key);
    }

    if (this.queue.length >= this.maxQueueSize) {
      throw new ConcurrencyLimitError("full", "Concurrency capacity and queue are full");
    }

    this.incrementKey(key);

    return new Promise<() => void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        key,
        timer: null,
        grant: () => {
          if (waiter.timer) {
            clearTimeout(waiter.timer);
            waiter.timer = null;
          }
          resolve(this.createRelease(key));
        },
      };

      waiter.timer = setTimeout(() => {
        waiter.timer = null;
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
          this.decrementKey(key);
          reject(new ConcurrencyLimitError("timeout", "Timed out waiting for execution slot"));
        }
      }, this.queueTimeoutMs);
      waiter.timer.unref?.();

      this.queue.push(waiter);
    });
  }

  private createRelease(key?: string): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.decrementKey(key);

      const next = this.queue.shift();
      if (next) {
        next.grant();
      } else {
        this.activeCount = Math.max(0, this.activeCount - 1);
      }
    };
  }

  private incrementKey(key?: string) {
    if (key === undefined || this.maxConcurrentPerKey === undefined) {
      return;
    }
    this.heldOrQueuedByKey.set(key, (this.heldOrQueuedByKey.get(key) ?? 0) + 1);
  }

  private decrementKey(key?: string) {
    if (key === undefined || this.maxConcurrentPerKey === undefined) {
      return;
    }
    const next = (this.heldOrQueuedByKey.get(key) ?? 0) - 1;
    if (next <= 0) {
      this.heldOrQueuedByKey.delete(key);
    } else {
      this.heldOrQueuedByKey.set(key, next);
    }
  }
}
