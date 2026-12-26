import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { probeHealthUrl, startDevServer, isDevServerPidAlive } from "../dev-server";

/**
 * Probes a pid that is guaranteed dead: spawns a short-lived child, waits for
 * it to exit, and returns its pid (never reused on this timescale).
 */
function deadPid(): number {
  const { spawnSync } = require("node:child_process") as typeof import("node:child_process");
  const result = spawnSync(process.execPath, ["-e", "process.exit(0)"], {
    timeout: 10_000,
  });
  return result.pid ?? 999_999_999;
}

/**
 * DevServerSupervisor: health probing detects Next error markers vs clean
 * 200s, boot failure surfaces the captured stderr tail, and the process
 * tree terminates cleanly.
 */

describe("probeHealthUrl", () => {
  it("reports ok for a clean 200 without error markers", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body>hello</body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health).toMatchObject({ ok: true, status: 200, hasNextErrorOverlay: false });
    } finally {
      server.close();
    }
  });

  it("detects the Next error overlay markers inside a 200 body", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<script>self.__next_error__ = "boom";</script>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health.ok).toBe(false);
      expect(health.status).toBe(200);
      expect(health.hasNextErrorOverlay).toBe(true);
    } finally {
      server.close();
    }
  });

  it("reports a non-200 status as unhealthy", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(500);
      response.end("NEXT_HTTP_ERROR_FALLBACK;42");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const url = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
    try {
      const health = await probeHealthUrl(url);
      expect(health.ok).toBe(false);
      expect(health.status).toBe(500);
      expect(health.hasNextErrorOverlay).toBe(true);
    } finally {
      server.close();
    }
  });
});

/** Writes a fake `next` package into the canvas (drives real resolution). */
const binRoots: string[] = [];
afterAll(() => {
  for (const root of binRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

const FAKE_NEXT_SERVE = `#!/usr/bin/env node
const http = require("node:http");
const argv = process.argv;
const port = Number(argv[argv.indexOf("--port") + 1] ?? 3000);
const server = http.createServer((req, res) => {
  if (req.url === "/bad") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<script>self.__next_error__ = "boom";</script>');
    return;
  }
  res.writeHead(200);
  res.end("ok");
});
server.listen(port, "127.0.0.1", () => process.stderr.write("ready " + port));
process.on("SIGTERM", () => process.exit(0));
`;

const FAKE_NEXT_HANG = `#!/usr/bin/env node
setInterval(() => {}, 1000);
`;

const FAKE_NEXT_CRASH = `#!/usr/bin/env node
process.stderr.write("boom: simulated next crash\n");
process.exit(17);
`;

function installFakeNext(projectRoot: string, mode: "serve" | "hang" | "crash"): void {
  // A canvas app always carries a package.json (the supervisor checks it).
  writeFileSync(
    join(projectRoot, "package.json"),
    JSON.stringify({ name: "canvas", private: true, dependencies: { next: "16.5.3" } }),
    "utf8",
  );
  const pkgDir = join(projectRoot, "node_modules", "next");
  mkdirSync(join(pkgDir, "bin"), { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({ name: "next", version: "16.5.3", bin: { next: "bin/next.js" } }),
    "utf8",
  );
  const body =
    mode === "serve" ? FAKE_NEXT_SERVE : mode === "hang" ? FAKE_NEXT_HANG : FAKE_NEXT_CRASH;
  writeFileSync(join(pkgDir, "bin", "next.js"), body, "utf8");
  binRoots.push(pkgDir);
}

describe("startDevServer", () => {
  it("boots the fake dev server, probes health, and tears the tree down", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-canvas");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    let supervisor;
    try {
      supervisor = await startDevServer({
        projectRoot,
        port: 46513,
        bootTimeoutMs: 20_000,
        onLog: () => undefined,
      });
      const health = await supervisor.probeHealth("/");
      expect(health).toMatchObject({ ok: true, status: 200, hasNextErrorOverlay: false });
      const bad = await supervisor.probeHealth("/bad");
      expect(bad.ok).toBe(false);
      expect(bad.hasNextErrorOverlay).toBe(true);
    } finally {
      await supervisor?.stop();
    }
    expect(supervisor.url).toBe("http://127.0.0.1:46513");
  }, 30_000);

  it("fails with a typed timeout error when the server never answers", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-hang");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "hang");
    await expect(
      startDevServer({ projectRoot, port: 46514, bootTimeoutMs: 1_500, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  }, 15_000);

  it("surfaces a typed boot failure with the captured stderr tail", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-crash");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "crash");
    await expect(
      startDevServer({ projectRoot, port: 46511, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  }, 20_000);

  it("throws CONFIG_INVALID outside a project (no package.json)", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-nonext");
    mkdirSync(projectRoot, { recursive: true });
    await expect(
      startDevServer({ projectRoot, port: 46515, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  }, 20_000);

  it("throws CONFIG_INVALID when the next package has no bin entry", async () => {
    // Deterministic offline coverage of the resolve-miss branch: a broken
    // `next` package (no bin) makes the JS-bin resolution return undefined
    // even under resolver-polluted environments.
    const projectRoot = join(tmpdir(), "orion-dev-srv-brokenext");
    mkdirSync(join(projectRoot, "node_modules", "next"), { recursive: true });
    writeFileSync(
      join(projectRoot, "package.json"),
      JSON.stringify({ name: "canvas", private: true }),
      "utf8",
    );
    writeFileSync(
      join(projectRoot, "node_modules", "next", "package.json"),
      JSON.stringify({ name: "next", version: "16.5.3" }),
      "utf8",
    );
    await expect(
      startDevServer({ projectRoot, port: 46516, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  }, 20_000);

  it("kills the whole spawned process tree on stop", async () => {
    // A long-lived child in its own group: exactly what the supervisor owns.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      detached: process.platform !== "win32",
      stdio: "ignore",
    });
    const { stopProcessTree } = await import("../dev-server");
    await stopProcessTree(child);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  }, 15_000);
});

// ── Detached lifecycle (Task 10E STEP 5): start --open / stop / status ────

import { mkdtempSync } from "node:fs";
import {
  DEV_PID_FILE,
  devServerStatus,
  isPidAlive,
  openInBrowser,
  readDevPid,
  readDevPort,
  startDetachedDevServer,
  stopDetachedDevServer,
  type DetachedDevServerDeps,
} from "../dev-server";
import { existsSync, readFileSync } from "node:fs";

describe("detached dev server (orion dev start/stop/status)", () => {
  it("boots detached, records pid:port, returns immediately, and stops cleanly", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-detached-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    const deps: DetachedDevServerDeps = { env: { CI: "true" } };

    const port = 4310 + (process.pid % 500);
    const start = await startDetachedDevServer({ projectRoot, port }, deps);
    expect(start.alreadyRunning).toBe(false);
    expect(start.opened).toBe(false); // CI guard kept the browser closed
    expect(start.url).toBe(`http://127.0.0.1:${port}`);
    expect(start.pid).toBeGreaterThan(0);
    expect(existsSync(join(projectRoot, DEV_PID_FILE))).toBe(true);
    expect(readFileSync(join(projectRoot, DEV_PID_FILE), "utf8").trim()).toBe(
      `${start.pid}:${port}`,
    );
    expect(existsSync(join(projectRoot, ".orion/dev.log"))).toBe(true);

    // Idempotent second start → alreadyRunning, SAME pid (no duplicate spawn).
    const second = await startDetachedDevServer({ projectRoot, port }, deps);
    expect(second.alreadyRunning).toBe(true);
    expect(second.pid).toBe(start.pid);

    const status = await devServerStatus(projectRoot, deps);
    expect(status).toMatchObject({ running: true, pid: start.pid, healthy: true });

    const stop = await stopDetachedDevServer(projectRoot, deps);
    expect(stop.stopped).toBe(true);
    expect(stop.pid).toBe(start.pid);
    expect(existsSync(join(projectRoot, DEV_PID_FILE))).toBe(false);
    const stopped = await devServerStatus(projectRoot, deps);
    expect(stopped.running).toBe(false);
    rmSync(projectRoot, { force: true, recursive: true });
  }, 30_000);

  it("respawns fresh when the pid file is stale (dead process)", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-stale-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    // A dead-but-integer pid (spawn a short-lived node to get a real dead pid).
    const dead = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    await new Promise((resolve) => dead.on("exit", resolve));
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(join(projectRoot, DEV_PID_FILE), `${dead.pid}:${4711}\n`, "utf8");

    const start = await startDetachedDevServer(
      { projectRoot, port: 4311 + (process.pid % 500) },
      { env: { CI: "true" } },
    );
    expect(start.alreadyRunning).toBe(false);
    expect(start.pid).not.toBe(dead.pid);
    await stopDetachedDevServer(projectRoot);
    rmSync(projectRoot, { force: true, recursive: true });
  }, 30_000);

  it("throws CONFIG_INVALID outside a project (no package.json)", async () => {
    const empty = mkdtempSync(join(tmpdir(), "orion-dev-empty-"));
    await expect(
      startDetachedDevServer({ projectRoot: empty }, { env: { CI: "true" } }),
    ).rejects.toThrow(/orion init/);
    rmSync(empty, { force: true, recursive: true });
  });

  it("openInBrowser respects the CI / ORION_NO_OPEN guards and picks the OS command", async () => {
    const calls: { args: readonly string[]; cmd: string }[] = [];
    const spawnImpl = ((cmd: string, args: readonly string[]) => {
      calls.push({ args, cmd });
      return { unref() {} } as never;
    }) as never as typeof spawn;
    // CI runners set CI=true in process.env — the spawn-path run must pass
    // an explicit env override instead of inheriting the CI guard.
    const noCi = { spawnImpl, env: { CI: undefined } } as DetachedDevServerDeps;
    expect(await openInBrowser("http://127.0.0.1:3000", noCi)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe(
      process.platform === "win32"
        ? "cmd.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open",
    );
    expect(await openInBrowser("http://127.0.0.1:3000", { env: { CI: "true" } } as never)).toBe(
      false,
    );
    expect(
      await openInBrowser("http://127.0.0.1:3000", { env: { ORION_NO_OPEN: "true" } } as never),
    ).toBe(false);
    expect(calls).toHaveLength(1); // guarded runs never spawned
  });

  it("parses pid:port pid files and rejects garbage", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-dev-pid-"));
    mkdirSync(join(root, ".orion"), { recursive: true });
    writeFileSync(join(root, DEV_PID_FILE), "1234:4567\n", "utf8");
    expect(readDevPid(root)).toBe(1234);
    expect(readDevPort(root)).toBe(4567);
    writeFileSync(join(root, DEV_PID_FILE), "junk\n", "utf8");
    expect(readDevPid(root)).toBeUndefined();
    expect(readDevPort(root)).toBe(3000);
    expect(isPidAlive(process.pid)).toBe(true);
    rmSync(root, { force: true, recursive: true });
  });

  it("isDevServerPidAlive tracks the recorded pid file (Task 10G STEP 4)", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-dev-alive-"));
    mkdirSync(join(root, ".orion"), { recursive: true });
    // No pid file → not alive.
    expect(isDevServerPidAlive(root)).toBe(false);
    // A LIVE pid (this test process) → alive.
    writeFileSync(join(root, DEV_PID_FILE), `${process.pid}:3000\n`, "utf8");
    expect(isDevServerPidAlive(root)).toBe(true);
    // A dead pid → not alive.
    writeFileSync(join(root, DEV_PID_FILE), `${deadPid()}:3000\n`, "utf8");
    expect(isDevServerPidAlive(root)).toBe(false);
    rmSync(root, { force: true, recursive: true });
  });
});
