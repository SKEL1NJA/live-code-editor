import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  DockerSandboxRunner,
  type DockerSandboxOptions,
} from "../src/modules/execution/docker.runner.js";

interface FakeChildProcess extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function createFakeProcess(): FakeChildProcess {
  const proc = new EventEmitter() as FakeChildProcess;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn(() => true);
  return proc;
}

describe("DockerSandboxRunner container cleanup resilience (Finding 8)", () => {
  it("retries docker rm -f when the initial cleanup attempt fails transiently", async () => {
    let rmAttempts = 0;
    const onCleanupError = vi.fn();

    const spawnProcess = vi.fn((_cmd: string, args: readonly string[]) => {
      const proc = createFakeProcess();

      if (args[0] === "run") {
        // Simulate infinite loop container that only closes after successful rm -f
        proc.kill = vi.fn(() => true);
        return proc;
      }

      if (args[0] === "rm") {
        rmAttempts += 1;
        setImmediate(() => {
          if (rmAttempts === 1) {
            proc.stderr.write("Error response from daemon: removal already in progress\n");
            proc.stderr.end();
            proc.emit("close", 1);
          } else {
            proc.stderr.end();
            proc.emit("close", 0);
            // Once container is removed, docker run exits
            const runCall = spawnProcess.mock.results[0]?.value as FakeChildProcess | undefined;
            runCall?.emit("close", 137);
          }
        });
      }

      return proc;
    });

    const runner = new DockerSandboxRunner({
      image: "sandbox:test",
      timeoutMs: 40,
      cleanupRetries: 3,
      cleanupRetryDelayMs: 15,
      onCleanupError,
      spawnProcess: spawnProcess as unknown as DockerSandboxOptions["spawnProcess"],
    });

    const result = await runner.execute({
      language: "javascript",
      code: "while (true) {}",
    });

    expect(result.timedOut).toBe(true);
    expect(rmAttempts).toBe(2);
    expect(onCleanupError).not.toHaveBeenCalled();
  });

  it("reports persistent container cleanup failures via onCleanupError after retries", async () => {
    let rmAttempts = 0;
    const onCleanupError = vi.fn();

    const spawnProcess = vi.fn((_cmd: string, args: readonly string[]) => {
      const proc = createFakeProcess();

      if (args[0] === "run") {
        proc.kill = vi.fn(() => {
          setImmediate(() => proc.emit("close", 137));
          return true;
        });
        return proc;
      }

      if (args[0] === "rm") {
        rmAttempts += 1;
        setImmediate(() => {
          proc.stderr.write("Cannot connect to the Docker daemon\n");
          proc.stderr.end();
          proc.emit("close", 1);
        });
      }

      return proc;
    });

    const runner = new DockerSandboxRunner({
      image: "sandbox:test",
      timeoutMs: 30,
      cleanupRetries: 3,
      cleanupRetryDelayMs: 10,
      onCleanupError,
      spawnProcess: spawnProcess as unknown as DockerSandboxOptions["spawnProcess"],
    });

    const result = await runner.execute({
      language: "python",
      code: "while True: pass",
    });

    expect(result.timedOut).toBe(true);
    expect(rmAttempts).toBe(3);
    expect(onCleanupError).toHaveBeenCalledTimes(1);
    expect(onCleanupError).toHaveBeenCalledWith(
      expect.objectContaining({
        containerName: expect.stringMatching(/^lce-sandbox-/),
        attempts: 3,
        lastError: expect.stringMatching(/Cannot connect to the Docker daemon/),
      })
    );
  });
});
