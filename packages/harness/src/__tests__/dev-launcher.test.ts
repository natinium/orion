import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEV_PID_FILE, startDetachedDevServer, stopDetachedDevServer } from "../dev-server";

/**
 * Task 11H FIX 2 — the detached dev-server boot is ONE clean cross-OS path:
 * a DIRECT `spawn(process.execPath, [nextBin, "dev", …], { detached: true,
 * windowsHide: true, stdio: ["ignore", logFd, logFd] })` + `child.unref()`.
 * The 11E `cmd.exe start /b` + `.orion/dev-launcher.mjs` wrapper shared the
 * parent's piped stdout handle (empty JSON envelope) and is REVERTED.
 *
 * These tests prove the direct path on a stand-in HTTP server:
 * 1. through the REAL `startDetachedDevServer` — the pid recorded in
 *    `.orion/dev.pid` is alive, the log receives output, teardown kills it;
 * 2. the detached child SURVIVES its parent's exit (the Rounds 2–4 Windows
 *    proof, encoded): a short-lived parent spawns detached and exits, and
 *    the server is still reachable from this process afterwards.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-dev-direct-"));
const binRoots: string[] = [];
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

const FAKE_NEXT_SERVE = `#!/usr/bin/env node
const http = require("node:http");
const argv = process.argv;
const port = Number(argv[argv.indexOf("--port") + 1] ?? 3000);
const server = http.createServer((_req, res) => {
  res.writeHead(200);
  res.end("ok");
});
server.listen(port, "127.0.0.1", () => {
  process.stdout.write("fake-next-dev ready on port " + port + "\\n");
});
process.on("SIGTERM", () => process.exit(0));
`;

/** Installs a stand-in `next` bin whose CLI serves HTTP on the --port arg. */
function installFakeNext(projectRoot: string): void {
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
  writeFileSync(join(pkgDir, "bin", "next.js"), FAKE_NEXT_SERVE, "utf8");
  binRoots.push(pkgDir);
}

/** True when the process is addressable (ESRCH means it exited). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for `predicate()` with a deadline (50ms poll). */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("direct detached dev-server boot (Task 11H FIX 2)", () => {
  it("records a LIVE pid in .orion/dev.pid, logs output, and tears down cleanly", async () => {
    const projectRoot = join(tempRoot, "project");
    mkdirSync(projectRoot, { recursive: true });
    installFakeNext(projectRoot);
    const port = 39_871 + Math.floor(Math.random() * 100);

    const start = await startDetachedDevServer({
      projectRoot,
      port,
      strictPort: true,
      bootTimeoutMs: 20_000,
    });
    try {
      expect(start.alreadyRunning).toBe(false);
      expect(start.port).toBe(port);
      expect(start.pid).toBeDefined();
      // The recorded pid is the REAL detached node process — alive.
      const record = readFileSync(join(projectRoot, DEV_PID_FILE), "utf8").trim();
      const [pidText, portText] = record.split(":");
      const pid = Number.parseInt(pidText ?? "", 10);
      expect(Number.isFinite(pid) && pid > 0).toBe(true);
      expect(portText).toBe(String(port));
      expect(pid).toBe(start.pid);
      expect(pidAlive(pid)).toBe(true);
      // The log received the fake dev server's boot output.
      await waitFor(
        () =>
          existsSync(join(projectRoot, ".orion", "dev.log")) &&
          readFileSync(join(projectRoot, ".orion", "dev.log"), "utf8").includes(
            "fake-next-dev ready",
          ),
        "the dev log ready line",
      );
    } finally {
      await stopDetachedDevServer(projectRoot);
    }
    // Teardown killed the recorded pid cleanly.
    await waitFor(() => !isRecordedPidAlive(projectRoot), "the dev server to exit");
    expect(isRecordedPidAlive(projectRoot)).toBe(false);
  }, 60_000);

  it("a detached spawn survives its parent's exit (no launcher wrapper involved)", async () => {
    const dir = join(tempRoot, "survival");
    mkdirSync(dir, { recursive: true });
    const port = 39_971 + Math.floor(Math.random() * 20);
    const serverScript = join(dir, "fake-next-dev.cjs");
    writeFileSync(serverScript, FAKE_NEXT_SERVE, "utf8");
    const logPath = join(dir, "dev.log");
    const pidFile = join(dir, "child.pid");

    // A SHORT-LIVED parent runs the EXACT production spawn recipe (direct
    // detached spawn + unref + parent-side closeSync) and exits immediately.
    const parentScript = join(dir, "short-lived-parent.mjs");
    writeFileSync(
      parentScript,
      [
        `import { spawn } from "node:child_process";`,
        `import { closeSync, openSync, writeFileSync } from "node:fs";`,
        `const logFd = openSync(${JSON.stringify(logPath)}, "a");`,
        `const child = spawn(process.execPath, [${JSON.stringify(serverScript)}, "dev", "--turbopack", "--port", String(${port})], {`,
        `  cwd: ${JSON.stringify(dir)},`,
        `  shell: false,`,
        `  detached: true,`,
        `  windowsHide: true,`,
        `  stdio: ["ignore", logFd, logFd],`,
        `});`,
        `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
        `child.unref();`,
        `closeSync(logFd);`,
        `process.exit(0);`,
        ``,
      ].join("\n"),
      "utf8",
    );
    const parent = spawnSync(process.execPath, [parentScript], { timeout: 15_000 });
    expect(parent.status).toBe(0);

    // The child OUTLIVED its parent — the exact Windows Rounds 2–4 proof.
    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    expect(Number.isFinite(pid) && pid > 0).toBe(true);
    await waitFor(
      () => existsSync(logPath) && readFileSync(logPath, "utf8").includes("fake-next-dev ready"),
      "the log ready line",
    );
    expect(pidAlive(pid)).toBe(true);

    // Teardown kills the surviving detached child cleanly.
    process.kill(pid, "SIGTERM");
    await waitFor(() => !pidAlive(pid), "the detached child to exit");
    expect(pidAlive(pid)).toBe(false);
  }, 60_000);
});

/** Reads `.orion/dev.pid` and reports whether the recorded pid is alive. */
function isRecordedPidAlive(projectRoot: string): boolean {
  try {
    const record = readFileSync(join(projectRoot, DEV_PID_FILE), "utf8").trim();
    const pid = Number.parseInt(record.split(":")[0] ?? "", 10);
    return Number.isFinite(pid) && pid > 0 && pidAlive(pid);
  } catch {
    return false;
  }
}
