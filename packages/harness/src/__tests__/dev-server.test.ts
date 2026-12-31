import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  findAvailablePort,
  probeHealthUrl,
  startDevServer,
  isDevServerPidAlive,
} from "../dev-server";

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
server.listen(port, "127.0.0.1", () => {
  process.stdout.write("ready " + port + "\\n");
  process.stderr.write("ready " + port);
});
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

  it("advances to the next free port when the requested port is busy (Task 10H STEP 1)", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-busyport");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    // The OTHER app: a real HTTP server already answering on the port the
    // caller asked for (the live Round-4 Windows failure shape).
    const busyPort = 46310 + (process.pid % 400);
    const other = createServer((_request, response) => {
      response.writeHead(200);
      response.end("another app");
    });
    await new Promise<void>((resolve) => other.listen(busyPort, "127.0.0.1", resolve));
    let supervisor;
    try {
      supervisor = await startDevServer({
        projectRoot,
        port: busyPort,
        bootTimeoutMs: 20_000,
        onLog: () => undefined,
      });
      expect(supervisor.port).toBeGreaterThan(busyPort);
      const health = await supervisor.probeHealth("/");
      expect(health.ok).toBe(true);
    } finally {
      await supervisor?.stop();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  }, 30_000);

  it("surfaces DEV_SERVER_EXITED when the child dies during boot (Task 10H STEP 1)", async () => {
    const projectRoot = join(tmpdir(), "orion-dev-srv-crash");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "crash");
    await expect(
      startDevServer({ projectRoot, port: 46511, bootTimeoutMs: 3_000, onLog: () => undefined }),
    ).rejects.toMatchObject({ code: "DEV_SERVER_EXITED" });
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
  readDevServerEndpoint,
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
      return { unref() {}, once() {} } as never;
    }) as never as typeof spawn;
    // CI runners set CI=true in process.env — the spawn-path run must pass
    // an explicit env override instead of inheriting the CI guard.
    const noCi = { spawnImpl, env: { CI: undefined } } as DetachedDevServerDeps;
    expect(await openInBrowser("http://127.0.0.1:3000", noCi)).toMatchObject({ opened: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe(
      process.platform === "win32"
        ? "cmd.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open",
    );
    expect(
      await openInBrowser("http://127.0.0.1:3000", { env: { CI: "true" } } as never),
    ).toMatchObject({ opened: false });
    expect(
      await openInBrowser("http://127.0.0.1:3000", { env: { ORION_NO_OPEN: "true" } } as never),
    ).toMatchObject({ opened: false });
    expect(calls).toHaveLength(1); // guarded runs never spawned
  });

  it("falls back down the Windows opener chain when the primary fails (Task 11J STEP 1: NO cmd.exe)", async () => {
    const spawnedFiles: string[] = [];
    const spawnImpl = ((cmd: string) => {
      spawnedFiles.push(cmd);
      // Primary rundll32 fails to spawn; explorer.exe succeeds.
      if (cmd === "rundll32.exe") {
        return {
          unref() {},
          once(event: string, cb: (error: Error) => void) {
            if (event === "error") cb(new Error("spawn rundll32.exe ENOENT"));
          },
        } as never;
      }
      return { unref() {}, once() {} } as never;
    }) as never as typeof spawn;
    const result = await openInBrowser("http://127.0.0.1:3000", {
      spawnImpl,
      platform: "win32",
      env: { CI: undefined },
    } as DetachedDevServerDeps);
    expect(result).toMatchObject({ opened: true, opener: "explorer.exe" });
    // Task 11J STEP 1: cmd.exe NEVER appears — GUI-subsystem openers only.
    expect(spawnedFiles).toEqual(["rundll32.exe", "explorer.exe"]);
    expect(spawnedFiles).not.toContain("cmd.exe");
  });

  it("reports a structured error when every Windows opener fails (Task 11J STEP 1)", async () => {
    const spawnImpl = ((cmd: string) => {
      return {
        unref() {},
        once(event: string, cb: (error: Error) => void) {
          if (event === "error") cb(new Error(`spawn ${cmd} ENOENT`));
        },
      } as never;
    }) as never as typeof spawn;
    const result = await openInBrowser("http://127.0.0.1:3000", {
      spawnImpl,
      platform: "win32",
      env: { CI: undefined },
    } as DetachedDevServerDeps);
    expect(result.opened).toBe(false);
    expect(result.error).toContain("all Windows openers failed");
    // The chain is rundll32 → explorer.exe; the LAST failure surfaces.
    expect(result.error).toContain("explorer.exe");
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

  it("readDevServerEndpoint requires a live pid and returns pid+port (Task 10H STEP 1)", () => {
    const root = mkdtempSync(join(tmpdir(), "orion-dev-endpoint-"));
    mkdirSync(join(root, ".orion"), { recursive: true });
    expect(readDevServerEndpoint(root)).toBeUndefined();
    writeFileSync(join(root, DEV_PID_FILE), `${process.pid}:3210\n`, "utf8");
    expect(readDevServerEndpoint(root)).toEqual({ pid: process.pid, port: 3210 });
    writeFileSync(join(root, DEV_PID_FILE), `${deadPid()}:3210\n`, "utf8");
    expect(readDevServerEndpoint(root)).toBeUndefined();
    rmSync(root, { force: true, recursive: true });
  });
});

describe("port selection edge coverage (Task 10H STEP 1)", () => {
  it("marks a port busy via the HTTP probe fallback when no listener is bindable", async () => {
    // A port invisible to the TCP bind checks is still caught by Check B:
    // any HTTP response (even a synthetic one) marks the port busy. The
    // fake fetch answers ONLY the start candidate; every other candidate
    // is connection-refused (free).
    const start = 46690 + (process.pid % 400);
    const scan = await findAvailablePort(start, 10, {
      fetchImpl: (async (url: Parameters<typeof fetch>[0]) => {
        if (String(url).includes(`:${start}/`)) {
          return { status: 200, ok: true } as unknown as Response;
        }
        throw new TypeError("fetch failed (ECONNREFUSED)");
      }) as typeof fetch,
    });
    expect(scan.port).toBe(start + 1);
    expect(scan.skippedBusyPorts).toEqual([start]);
  });

  it("boots on the requested port under --strict-port when it is free", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-strict-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    // Shared CI runners can steal a pid-derived ephemeral port between the
    // free-probe and the boot (main CI flaked exactly here on Node 24).
    // PORT_IN_USE at port_select means NOTHING was spawned — retry the whole
    // scenario with a fresh candidate. Strict refusal under an OCCUPIED port
    // stays covered by the dedicated negative test, which holds the bind.
    let start: Awaited<ReturnType<typeof startDetachedDevServer>> | undefined;
    let usedPort = -1;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const port = 45910 + ((process.pid + attempt * 17) % 400);
      usedPort = port;
      try {
        start = await startDetachedDevServer(
          { projectRoot, port, strictPort: true, bootTimeoutMs: 20_000 },
          { env: { CI: "true" } },
        );
        break;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "PORT_IN_USE" || attempt === 4) {
          rmSync(projectRoot, { force: true, recursive: true });
          throw error;
        }
      }
    }
    try {
      // strict-port ALWAYS boots exactly on the port it accepted.
      expect(start?.port).toBe(usedPort);
      expect(start?.skippedBusyPorts).toEqual([]);
    } finally {
      await stopDetachedDevServer(projectRoot);
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 60_000);
});

describe("detached failure diagnostics coverage (Task 10H STEP 1)", () => {
  it("fails when an already-running server turns unhealthy at verify", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-already-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), "{}", "utf8");
    // A LIVE pid (this test process) + a probe that answers 200 first and
    // serves an error overlay at the app_verified step.
    writeFileSync(join(projectRoot, DEV_PID_FILE), `${process.pid}:3211\n`, "utf8");
    let call = 0;
    const probeImpl = (async () => {
      call += 1;
      if (call === 1) {
        return { ok: true, status: 200, hasNextErrorOverlay: false, snippet: "" };
      }
      return { ok: false, status: 200, hasNextErrorOverlay: true, snippet: "__next_error__" };
    }) as never as typeof probeHealthUrl;
    await expect(
      startDetachedDevServer({ projectRoot, open: false }, { env: { CI: "true" }, probeImpl }),
    ).rejects.toMatchObject({ code: "DEV_START_FAILED" });
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("kills a live-but-unhealthy recorded pid and respawns fresh", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-stalekill-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    // A real, killable, live pid in its own group (never this test process).
    const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      detached: true,
      stdio: "ignore",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(join(projectRoot, DEV_PID_FILE), `${victim.pid}:3212\n`, "utf8");
    // The recorded pid is alive but answers nothing → Orion kills it first.
    const start = await startDetachedDevServer(
      { projectRoot, port: 3212, bootTimeoutMs: 20_000 },
      { env: { CI: "true" } },
    );
    try {
      expect(start.alreadyRunning).toBe(false);
      expect(start.pid).not.toBe(victim.pid);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(isPidAlive(victim.pid ?? -1)).toBe(false);
    } finally {
      await stopDetachedDevServer(projectRoot);
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 30_000);

  it("reports DEV_START_FAILED with the trace when the boot times out", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-timeout-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "hang");
    await expect(
      startDetachedDevServer(
        { projectRoot, port: 45810 + (process.pid % 400), bootTimeoutMs: 1_500 },
        { env: { CI: "true" } },
      ),
    ).rejects.toMatchObject({
      code: "DEV_START_FAILED",
      details: { failedStep: "http_ready" },
    });
    expect(existsSync(join(projectRoot, DEV_PID_FILE))).toBe(false);
    rmSync(projectRoot, { force: true, recursive: true });
  }, 15_000);

  it("fails DEV_SERVER_EXITED when the booting process dies after readiness", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-ghost-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), "{}", "utf8");
    // A fake spawn that reports a pid the probe cannot keep alive: the HTTP
    // probe answers 200 (fake probeImpl), but the pid never exists.
    const probeImpl = (async () => {
      return { ok: true, status: 200, hasNextErrorOverlay: false, snippet: "" };
    }) as never as typeof probeHealthUrl;
    const fakeSpawn = (() => {
      return { pid: undefined, unref() {}, once() {} } as never;
    }) as never as typeof spawn;
    await expect(
      startDetachedDevServer(
        { projectRoot, port: 45710 + (process.pid % 400), bootTimeoutMs: 5_000 },
        { env: { CI: "true" }, probeImpl, spawnImpl: fakeSpawn },
      ),
    ).rejects.toMatchObject({
      code: "DEV_SERVER_EXITED",
      details: { failedStep: "app_verified" },
    });
    rmSync(projectRoot, { force: true, recursive: true });
  }, 15_000);

  it("fails DEV_START_FAILED at app_verified when the final render carries an error overlay", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-overlay2-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), "{}", "utf8");
    // Boot probes: first not-up, then healthy. Final verify: overlay.
    let call = 0;
    const probeImpl = (async () => {
      call += 1;
      if (call === 1) {
        return { ok: false, status: 0, hasNextErrorOverlay: false, snippet: "" };
      }
      if (call === 2) {
        return { ok: true, status: 200, hasNextErrorOverlay: false, snippet: "" };
      }
      return { ok: false, status: 200, hasNextErrorOverlay: true, snippet: "__next_error__" };
    }) as never as typeof probeHealthUrl;
    const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      detached: true,
      stdio: "ignore",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fakeSpawn = ((cmd: string, args: readonly string[], options: never) => {
      if (cmd === process.execPath && args.includes("dev")) {
        void options;
        return victim;
      }
      return spawn(cmd, args, options);
    }) as never as typeof spawn;
    try {
      await expect(
        startDetachedDevServer(
          { projectRoot, port: 45610 + (process.pid % 400), bootTimeoutMs: 5_000 },
          { env: { CI: "true" }, probeImpl, spawnImpl: fakeSpawn },
        ),
      ).rejects.toMatchObject({
        code: "DEV_START_FAILED",
        details: { failedStep: "app_verified" },
      });
    } finally {
      try {
        process.kill(-(victim.pid ?? 0), "SIGKILL");
      } catch {
        victim.kill("SIGKILL");
      }
    }
    rmSync(projectRoot, { force: true, recursive: true });
  }, 20_000);
});

describe("stop/lifecycle edge coverage (Task 10H STEP 1)", () => {
  it("pid-file-less stop reports stopped:false; non-group-leader kill falls back", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-stop2-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    // No pid file at all → stopped:false.
    expect(await stopDetachedDevServer(projectRoot)).toEqual({ stopped: false });
    // A non-group-leader child exercises the POSIX fallback kill path.
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      stdio: "ignore",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(join(projectRoot, DEV_PID_FILE), `${child.pid}:3213\n`, "utf8");
    const stop = await stopDetachedDevServer(projectRoot);
    expect(stop.stopped).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isPidAlive(child.pid ?? -1)).toBe(false);
    rmSync(projectRoot, { force: true, recursive: true });
  }, 15_000);
});

describe("launch diagnostics helpers (Task 10H STEP 1)", () => {
  it("failedTraceStep names the first non-ok step", async () => {
    const { failedTraceStep } = await import("../dev-server");
    expect(failedTraceStep([])).toBeUndefined();
    const trace = [
      {
        step: "port_select",
        ok: true,
        port: 3000,
        requestedPort: 3000,
        skippedBusyPorts: [],
        ms: 1,
      },
      { step: "server_boot", ok: false, logPath: ".orion/dev.log", ms: 2 },
      { step: "http_ready", ok: false, url: "http://127.0.0.1:3000", status: 0, ms: 3 },
    ] as never as Parameters<typeof failedTraceStep>[0];
    expect(failedTraceStep(trace)).toBe("server_boot");
  });
});

// ── Task 10H STEP 1: dual-stack incremental port selection, strict child
// liveness, verified page load and the step-by-step launch trace ──────────

describe("findAvailablePort (Task 10H STEP 1)", () => {
  it("skips a port held by a real HTTP listener and reports the skip", async () => {
    const busyPort = 46990 + (process.pid % 400);
    const other = createServer((_request, response) => {
      response.writeHead(200);
      response.end("another app");
    });
    await new Promise<void>((resolve) => other.listen(busyPort, "127.0.0.1", resolve));
    try {
      const scan = await findAvailablePort(busyPort, 10);
      expect(scan.requestedPort).toBe(busyPort);
      expect(scan.port).toBe(busyPort + 1);
      expect(scan.skippedBusyPorts).toEqual([busyPort]);
    } finally {
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  it("returns the requested port itself when it is free", async () => {
    const freePort = 46890 + (process.pid % 400);
    const scan = await findAvailablePort(freePort, 10);
    expect(scan.port).toBe(freePort);
    expect(scan.skippedBusyPorts).toEqual([]);
  });

  it("fails with PORT_IN_USE when no candidate in the budget is free", async () => {
    const start = 46790 + (process.pid % 300);
    const servers = [];
    try {
      for (let offset = 0; offset < 5; offset += 1) {
        const server = createServer((_request, response) => {
          response.writeHead(200);
          response.end("busy");
        });
        await new Promise<void>((resolve) => server.listen(start + offset, "127.0.0.1", resolve));
        servers.push(server);
      }
      await expect(findAvailablePort(start, 5)).rejects.toMatchObject({ code: "PORT_IN_USE" });
    } finally {
      for (const server of servers) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  }, 30_000);
});

describe("detached dev server — strict liveness, verified load, trace (Task 10H STEP 1)", () => {
  it("never mistakes another app's 200 for readiness: child crash while a dummy server answers 200 → DEV_SERVER_EXITED", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-fool-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "crash");
    // The OTHER app answers 200 on the requested port for the WHOLE window.
    const busyPort = 46010 + (process.pid % 400);
    const other = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body>the other app</body></html>");
    });
    await new Promise<void>((resolve) => other.listen(busyPort, "127.0.0.1", resolve));
    try {
      // Auto mode: the scan SKIPS the busy port entirely, so the boot lands
      // on a clean port where the crashing child then exits → typed failure.
      await expect(
        startDetachedDevServer(
          { projectRoot, port: busyPort, bootTimeoutMs: 15_000 },
          { env: { CI: "true" } },
        ),
      ).rejects.toMatchObject({ code: "DEV_SERVER_EXITED" });
      expect(existsSync(join(projectRoot, DEV_PID_FILE))).toBe(false);
      // Strict mode: the busy port itself is refused with PORT_IN_USE —
      // never booted, never fooled.
      await expect(
        startDetachedDevServer(
          { projectRoot, port: busyPort, strictPort: true, bootTimeoutMs: 5_000 },
          { env: { CI: "true" } },
        ),
      ).rejects.toMatchObject({ code: "PORT_IN_USE" });
    } finally {
      await new Promise<void>((resolve) => other.close(() => resolve()));
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 30_000);

  it("records the full step-by-step trace: port_select → server_boot → http_ready → app_verified", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-trace-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    const port = 46110 + (process.pid % 400);
    const start = await startDetachedDevServer(
      { projectRoot, port, bootTimeoutMs: 20_000 },
      { env: { CI: "true" } },
    );
    try {
      expect(start.alreadyRunning).toBe(false);
      expect(start.port).toBe(port);
      expect(start.requestedPort).toBe(port);
      expect(start.skippedBusyPorts).toEqual([]);
      expect(start.trace.map((step) => step.step)).toEqual([
        "port_select",
        "server_boot",
        "http_ready",
        "browser_open",
        "app_verified",
      ]);
      for (const step of start.trace) {
        expect(step.ok).toBe(true);
        expect(step.ms).toBeGreaterThanOrEqual(0);
      }
      // Without --open the step is recorded but cleanly skipped.
      const openStep = start.trace.find((step) => step.step === "browser_open");
      expect(openStep?.opened).toBe(false);
      const ready = start.trace.find((step) => step.step === "http_ready");
      expect(ready?.url).toBe(`http://127.0.0.1:${port}`);
      const verified = start.trace.find((step) => step.step === "app_verified");
      expect(verified).toMatchObject({ hasErrorOverlay: false, url: `http://127.0.0.1:${port}` });
      // The pid file records the SELECTED port exactly.
      expect(`${readDevPid(projectRoot)}:${readDevPort(projectRoot)}`).toBe(`${start.pid}:${port}`);
    } finally {
      await stopDetachedDevServer(projectRoot);
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 30_000);

  it("includes the browser_open step with the opener when --open is requested", async () => {
    const projectRoot = join(tmpdir(), `orion-dev-10h-open-${process.pid}`);
    rmSync(projectRoot, { force: true, recursive: true });
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot, "serve");
    const calls: { cmd: string; args: readonly string[] }[] = [];
    const spawnImpl = ((cmd: string, args: readonly string[], options: never) => {
      calls.push({ cmd, args });
      // The dev-server spawn itself must be REAL (boots the fake next bin);
      // only the browser-opener spawn is intercepted.
      if (cmd === process.execPath) {
        return spawn(cmd, args, options);
      }
      return { unref() {}, once() {} } as never;
    }) as never as typeof spawn;
    const port = 46210 + (process.pid % 400);
    const start = await startDetachedDevServer(
      { projectRoot, port, open: true, bootTimeoutMs: 20_000 },
      { spawnImpl, env: { CI: undefined } } as DetachedDevServerDeps,
    );
    try {
      const openStep = start.trace.find((step) => step.step === "browser_open");
      expect(openStep).toBeDefined();
      expect(openStep?.opened).toBe(true);
      expect(openStep?.opener).toBeDefined();
      expect(start.opened).toBe(true);
      expect(calls.length).toBeGreaterThan(0);
    } finally {
      await stopDetachedDevServer(projectRoot);
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 30_000);
});
