import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Language } from "@live-code-editor/shared";
import { ConcurrencyLimiter } from "./rate-limiter.js";

export interface ExecutionRequest {
  language: Language;
  code: string;
  stdin?: string;
}

export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

export interface CodeRunner {
  execute(request: ExecutionRequest): Promise<ExecutionResult>;
  cleanupAll?(): Promise<void>;
}

export interface ContainerCleanupFailure {
  containerName: string;
  attempts: number;
  lastError: string;
}

export interface DockerSandboxOptions {
  image: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  maxConcurrent?: number;
  cleanupRetries?: number;
  cleanupRetryDelayMs?: number;
  cleanupTimeoutMs?: number;
  spawnProcess?: typeof spawn;
  onCleanupError?: (failure: ContainerCleanupFailure) => void;
}

const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_MAX_CONCURRENT_CONTAINERS = 4;
const DEFAULT_CLEANUP_RETRIES = 3;
const DEFAULT_CLEANUP_RETRY_DELAY_MS = 200;
const DEFAULT_CLEANUP_TIMEOUT_MS = 5000;
const MAX_CLEANUP_ERROR_BYTES = 4096;
const TRUNCATION_NOTICE = "\n[output truncated]";

export class DockerSandboxRunner implements CodeRunner {
  private readonly image: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly cleanupRetries: number;
  private readonly cleanupRetryDelayMs: number;
  private readonly cleanupTimeoutMs: number;
  private readonly spawnProcess: typeof spawn;
  private readonly onCleanupError?: (failure: ContainerCleanupFailure) => void;
  private readonly concurrencyLimiter: ConcurrencyLimiter;
  private readonly activeContainers = new Set<string>();

  constructor(options: DockerSandboxOptions) {
    this.image = options.image;
    this.timeoutMs = options.timeoutMs;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.cleanupRetries = Math.max(1, options.cleanupRetries ?? DEFAULT_CLEANUP_RETRIES);
    this.cleanupRetryDelayMs = Math.max(
      1,
      options.cleanupRetryDelayMs ?? DEFAULT_CLEANUP_RETRY_DELAY_MS
    );
    this.cleanupTimeoutMs = Math.max(
      100,
      options.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS
    );
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.onCleanupError = options.onCleanupError;
    const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_CONTAINERS;
    this.concurrencyLimiter = new ConcurrencyLimiter({
      maxConcurrent,
      maxQueueSize: maxConcurrent * 2,
    });
  }

  async cleanupAll(): Promise<void> {
    const names = Array.from(this.activeContainers);
    await Promise.all(
      names.map((name) => this.removeContainerWithRetry(name, () => true))
    );
    this.activeContainers.clear();
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    const release = await this.concurrencyLimiter.acquire();
    try {
      return await this.runContainer(request);
    } finally {
      release();
    }
  }

  private async runContainer(request: ExecutionRequest): Promise<ExecutionResult> {
    const containerName = `lce-sandbox-${randomUUID()}`;
    const pidsLimit = request.language === "java" ? "64" : "32";
    const memoryLimit = request.language === "java" ? "256m" : "128m";
    const effectiveTimeoutMs =
      request.language === "java" || request.language === "cpp"
        ? Math.max(this.timeoutMs, 8000)
        : this.timeoutMs;

    const args = [
      "run",
      "--rm",
      "-i",
      "--name",
      containerName,
      "--network=none",
      "--cpus=0.5",
      `--memory=${memoryLimit}`,
      `--memory-swap=${memoryLimit}`,
      `--pids-limit=${pidsLimit}`,
      "--read-only",
      "--tmpfs",
      "/tmp:rw,exec,nosuid,nodev,size=64m",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges:true",
      "--user",
      "10001:10001",
      this.image,
      request.language,
    ];

    const startTime = Date.now();
    const codeBuffer = Buffer.from(request.code, "utf8");
    const stdinBuffer = Buffer.from(request.stdin ?? "", "utf8");
    const headerBuffer = Buffer.from(`${codeBuffer.byteLength}\n`, "utf8");

    return new Promise<ExecutionResult>((resolve, reject) => {
      this.activeContainers.add(containerName);

      const child = this.spawnProcess("docker", args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutTruncated = false;
      let stderrTruncated = false;
      let timedOut = false;
      let runProcessClosed = false;
      let killPromise: Promise<void> | null = null;

      const forceKillContainer = () => {
        if (killPromise) {
          return;
        }
        child.kill("SIGKILL");
        killPromise = this.removeContainerWithRetry(
          containerName,
          () => runProcessClosed
        );
      };

      const timer = setTimeout(() => {
        timedOut = true;
        forceKillContainer();
      }, effectiveTimeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutTruncated) {
          return;
        }
        const remaining = this.maxOutputBytes - stdoutBytes;
        if (chunk.byteLength <= remaining) {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.byteLength;
        } else {
          if (remaining > 0) {
            stdoutChunks.push(chunk.subarray(0, remaining));
            stdoutBytes += remaining;
          }
          stdoutTruncated = true;
          forceKillContainer();
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrTruncated) {
          return;
        }
        const remaining = this.maxOutputBytes - stderrBytes;
        if (chunk.byteLength <= remaining) {
          stderrChunks.push(chunk);
          stderrBytes += chunk.byteLength;
        } else {
          if (remaining > 0) {
            stderrChunks.push(chunk.subarray(0, remaining));
            stderrBytes += remaining;
          }
          stderrTruncated = true;
          forceKillContainer();
        }
      });

      child.on("error", (err) => {
        runProcessClosed = true;
        clearTimeout(timer);
        forceKillContainer();
        void (killPromise ?? Promise.resolve()).finally(() => {
          this.activeContainers.delete(containerName);
          reject(err);
        });
      });

      child.on("close", (code) => {
        runProcessClosed = true;
        clearTimeout(timer);
        const finalize = () => {
          this.activeContainers.delete(containerName);
          const durationMs = Date.now() - startTime;
          let stdout = Buffer.concat(stdoutChunks).toString("utf8");
          let stderr = Buffer.concat(stderrChunks).toString("utf8");
          if (stdoutTruncated) {
            stdout += TRUNCATION_NOTICE;
          }
          if (stderrTruncated) {
            stderr += TRUNCATION_NOTICE;
          }
          resolve({
            stdout,
            stderr,
            exitCode: timedOut ? null : code,
            timedOut,
            durationMs,
          });
        };

        if (killPromise) {
          void killPromise.then(finalize);
        } else {
          finalize();
        }
      });

      child.stdin.on("error", () => {});
      child.stdin.write(headerBuffer);
      child.stdin.write(codeBuffer);
      if (stdinBuffer.byteLength > 0) {
        child.stdin.write(stdinBuffer);
      }
      child.stdin.end();
    });
  }

  private async removeContainerWithRetry(
    containerName: string,
    isRunProcessClosed: () => boolean
  ): Promise<void> {
    let lastError = "Unknown cleanup failure";

    for (let attempt = 1; attempt <= this.cleanupRetries; attempt += 1) {
      const outcome = await this.tryRemoveContainerOnce(containerName);

      if (outcome.ok) {
        return;
      }

      if (/No such container/i.test(outcome.error) && isRunProcessClosed()) {
        return;
      }

      lastError = outcome.error;

      if (attempt < this.cleanupRetries) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.cleanupRetryDelayMs * attempt)
        );
      }
    }

    this.onCleanupError?.({
      containerName,
      attempts: this.cleanupRetries,
      lastError,
    });
  }

  private tryRemoveContainerOnce(
    containerName: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: { ok: true } | { ok: false; error: string }) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(rmTimer);
        resolve(result);
      };

      const killer = this.spawnProcess("docker", ["rm", "-f", containerName], {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });

      const stderrChunks: Buffer[] = [];
      let stderrBytes = 0;

      killer.stderr?.on("data", (chunk: Buffer) => {
        const remaining = MAX_CLEANUP_ERROR_BYTES - stderrBytes;
        if (remaining <= 0) {
          return;
        }
        const slice = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
        stderrChunks.push(slice);
        stderrBytes += slice.byteLength;
      });

      const rmTimer = setTimeout(() => {
        killer.kill("SIGKILL");
        finish({ ok: false, error: "docker rm -f timed out" });
      }, this.cleanupTimeoutMs);
      rmTimer.unref?.();

      killer.once("error", (err) => {
        finish({ ok: false, error: err.message });
      });

      killer.once("close", (code) => {
        if (code === 0) {
          finish({ ok: true });
          return;
        }
        const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
        finish({
          ok: false,
          error: stderrText || `docker rm -f exited with code ${code ?? "null"}`,
        });
      });
    });
  }
}
