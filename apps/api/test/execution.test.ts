import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, registerUser, resetDatabase } from "./helpers.js";

describe("Sandboxed Code Execution API", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createTestApp({
      executionTimeoutMs: 6000,
      executionRateLimit: { maxRequests: 50, windowMs: 60_000 },
    });
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  async function setupRoom() {
    const owner = await registerUser(app, {
      email: "exec-owner@example.com",
      password: "password123",
      displayName: "ExecOwner",
    });
    const viewer = await registerUser(app, {
      email: "exec-viewer@example.com",
      password: "password123",
      displayName: "ExecViewer",
    });
    const outsider = await registerUser(app, {
      email: "exec-outsider@example.com",
      password: "password123",
      displayName: "ExecOutsider",
    });

    const roomRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { cookie: owner.cookie },
      payload: { name: "Sandbox Room" },
    });
    const roomId = roomRes.json().room.id as string;

    await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/members`,
      headers: { cookie: owner.cookie },
      payload: { email: viewer.user.email, role: "VIEWER" },
    });

    return { owner, viewer, outsider, roomId };
  }

  async function createFile(
    roomId: string,
    cookie: string,
    name: string,
    language: "cpp" | "python" | "java" | "javascript",
    content: string
  ) {
    const res = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files`,
      headers: { cookie },
      payload: { name, language, content },
    });
    expect(res.statusCode).toBe(201);
    return res.json().file.id as string;
  }

  it("executes JavaScript, Python, C++, and Java with stdin and reports errors", async () => {
    const { owner, roomId } = await setupRoom();

    const jsFile = await createFile(
      roomId,
      owner.cookie,
      "hello.js",
      "javascript",
      `const fs = require("fs"); const name = fs.readFileSync(0, "utf8").trim(); console.log("JS:" + name);`
    );
    const jsRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${jsFile}/execute`,
      headers: { cookie: owner.cookie },
      payload: { stdin: "Alice\n" },
    });
    expect(jsRes.statusCode).toBe(200);
    expect(jsRes.json().exitCode).toBe(0);
    expect(jsRes.json().timedOut).toBe(false);
    expect(jsRes.json().stdout.trim()).toBe("JS:Alice");

    const pyFile = await createFile(
      roomId,
      owner.cookie,
      "hello.py",
      "python",
      `import sys\nname = sys.stdin.read().strip()\nprint(f"PY:{name}")`
    );
    const pyRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${pyFile}/execute`,
      headers: { cookie: owner.cookie },
      payload: { stdin: "Bob\n" },
    });
    expect(pyRes.statusCode).toBe(200);
    expect(pyRes.json().exitCode).toBe(0);
    expect(pyRes.json().stdout.trim()).toBe("PY:Bob");

    const cppFile = await createFile(
      roomId,
      owner.cookie,
      "main.cpp",
      "cpp",
      `#include <iostream>\n#include <string>\nint main() { std::string s; std::cin >> s; std::cout << "CPP:" << s << std::endl; return 0; }`
    );
    const cppRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${cppFile}/execute`,
      headers: { cookie: owner.cookie },
      payload: { stdin: "Carol\n" },
    });
    expect(cppRes.statusCode).toBe(200);
    expect(cppRes.json().exitCode).toBe(0);
    expect(cppRes.json().stdout.trim()).toBe("CPP:Carol");

    const javaFile = await createFile(
      roomId,
      owner.cookie,
      "Main.java",
      "java",
      `import java.util.Scanner;\npublic class Main { public static void main(String[] args) { Scanner sc = new Scanner(System.in); System.out.println("JAVA:" + sc.next()); } }`
    );
    const javaRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${javaFile}/execute`,
      headers: { cookie: owner.cookie },
      payload: { stdin: "Dave\n" },
    });
    expect(javaRes.statusCode).toBe(200);
    expect(javaRes.json().exitCode).toBe(0);
    expect(javaRes.json().stdout.trim()).toBe("JAVA:Dave");

    const brokenCpp = await createFile(
      roomId,
      owner.cookie,
      "broken.cpp",
      "cpp",
      `int main() { return undeclared_var; }`
    );
    const brokenRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${brokenCpp}/execute`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    expect(brokenRes.statusCode).toBe(200);
    expect(brokenRes.json().exitCode).not.toBe(0);
    expect(brokenRes.json().stderr.length).toBeGreaterThan(0);
  }, 45_000);

  it("blocks unauthenticated users, outsiders, viewers, and enforces rate limits", async () => {
    const limitedApp = await createTestApp({
      executionTimeoutMs: 6000,
      executionRateLimit: { maxRequests: 2, windowMs: 60_000 },
    });

    try {
      await resetDatabase(limitedApp);
      const owner = await registerUser(limitedApp, {
        email: "rl-owner@example.com",
        password: "password123",
        displayName: "RLOwner",
      });
      const viewer = await registerUser(limitedApp, {
        email: "rl-viewer@example.com",
        password: "password123",
        displayName: "RLViewer",
      });
      const outsider = await registerUser(limitedApp, {
        email: "rl-outsider@example.com",
        password: "password123",
        displayName: "RLOutsider",
      });

      const roomRes = await limitedApp.inject({
        method: "POST",
        url: "/api/rooms",
        headers: { cookie: owner.cookie },
        payload: { name: "Authz Exec Room" },
      });
      const roomId = roomRes.json().room.id as string;

      await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/members`,
        headers: { cookie: owner.cookie },
        payload: { email: viewer.user.email, role: "VIEWER" },
      });

      const fileRes = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files`,
        headers: { cookie: owner.cookie },
        payload: { name: "ok.js", language: "javascript", content: "console.log(1);" },
      });
      const fileId = fileRes.json().file.id as string;

      const unauth = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
      });
      expect(unauth.statusCode).toBe(401);

      const outsiderExec = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
        headers: { cookie: outsider.cookie },
      });
      expect(outsiderExec.statusCode).toBe(403);

      const viewerExec = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
        headers: { cookie: viewer.cookie },
      });
      expect(viewerExec.statusCode).toBe(403);

      const run1 = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
        headers: { cookie: owner.cookie },
      });
      expect(run1.statusCode).toBe(200);

      const run2 = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
        headers: { cookie: owner.cookie },
      });
      expect(run2.statusCode).toBe(200);

      const run3 = await limitedApp.inject({
        method: "POST",
        url: `/api/rooms/${roomId}/files/${fileId}/execute`,
        headers: { cookie: owner.cookie },
      });
      expect(run3.statusCode).toBe(429);
      expect(run3.json().error.code).toBe("RATE_LIMITED");
    } finally {
      await limitedApp.close();
    }
  }, 30_000);

  it("contains hostile code: infinite loop, fork bomb, memory hog, network call, rootfs write, and stdout flood", async () => {
    const { owner, roomId } = await setupRoom();

    const loopFile = await createFile(
      roomId,
      owner.cookie,
      "loop.js",
      "javascript",
      `while (true) {}`
    );
    const loopRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${loopFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(loopRes.statusCode).toBe(200);
    expect(loopRes.json().timedOut).toBe(true);
    expect(loopRes.json().exitCode).toBeNull();

    const forkFile = await createFile(
      roomId,
      owner.cookie,
      "fork.py",
      "python",
      `import os\nfor _ in range(100):\n    os.fork()`
    );
    const forkRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${forkFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(forkRes.statusCode).toBe(200);
    expect(forkRes.json().exitCode).not.toBe(0);

    const memFile = await createFile(
      roomId,
      owner.cookie,
      "mem.py",
      "python",
      `buf = bytearray(256 * 1024 * 1024)\nprint(len(buf))`
    );
    const memRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${memFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(memRes.statusCode).toBe(200);
    expect(memRes.json().exitCode).not.toBe(0);

    const netFile = await createFile(
      roomId,
      owner.cookie,
      "net.py",
      "python",
      `import socket\nsocket.create_connection(("1.1.1.1", 80), timeout=2)`
    );
    const netRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${netFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(netRes.statusCode).toBe(200);
    expect(netRes.json().exitCode).not.toBe(0);
    expect(netRes.json().stderr).toMatch(/Network is unreachable|OSError/i);

    const fsFile = await createFile(
      roomId,
      owner.cookie,
      "fs.py",
      "python",
      `with open("/pwned.txt", "w") as f:\n    f.write("hacked")`
    );
    const fsRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${fsFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(fsRes.statusCode).toBe(200);
    expect(fsRes.json().exitCode).not.toBe(0);
    expect(fsRes.json().stderr).toMatch(/Read-only file system|PermissionError|OSError/i);

    const floodFile = await createFile(
      roomId,
      owner.cookie,
      "flood.py",
      "python",
      `while True:\n    print("A" * 1024)`
    );
    const floodRes = await app.inject({
      method: "POST",
      url: `/api/rooms/${roomId}/files/${floodFile}/execute`,
      headers: { cookie: owner.cookie },
    });
    expect(floodRes.statusCode).toBe(200);
    expect(floodRes.json().stdout).toContain("[output truncated]");
    expect(floodRes.json().stdout.length).toBeLessThanOrEqual(64 * 1024 + 100);
  }, 60_000);
});
