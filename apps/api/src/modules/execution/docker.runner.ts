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
}

export interface DockerSandboxOptions {
  image: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  maxConcurrent?: number;
}

const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_MAX_CONCURRENT_CONTAINERS = 4;
const TRUNCATION_NOTICE = "\n[output truncated]";

export class DockerSandboxRunner implements CodeRunner {
  private readonly image: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly concurrencyLimiter: ConcurrencyLimiter;

  constructor(options: DockerSandboxOptions) {
    this.image = options.image;
    this.timeoutMs = options.timeoutMs;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_CONTAINERS;
    this.concurrencyLimiter = new ConcurrencyLimiter({
      maxConcurrent,
      maxQueueSize: maxConcurrent * 2,
    });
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
      const child = spawn("docker", args, {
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
      let killPromise: Promise<void> | null = null;

      const forceKillContainer = () => {
        if (killPromise) {
          return;
        }
        child.kill("SIGKILL");
        killPromise = new Promise<void>((done) => {
          const killer = spawn("docker", ["rm", "-f", containerName], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.once("error", () => done());
          killer.once("close", () => done());
        });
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
        clearTimeout(timer);
        reject(err);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        const finalize = () => {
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
}
