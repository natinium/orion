import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Task 11I FIX 3 — the `orion dev` SUBPROCESS contract, driven through the
 * REAL packed CLI bin (`packages/cli/dist/bin.mjs`) exactly like the
 * Windows harness invokes it. The dogfood saw `dev start --open --json`
 * print EMPTY stdout and exit 0 while the PID died right after GET / 200;
 * these three separate processes pin the contract end-to-end:
 *
 * 1. `dev start --json` → stdout parses cleanly with ok/pid/url/steps[];
 * 2. `dev status --json` (SECOND process — the detached server survived
 *    the first one's exit) → running: true AND healthy: true;
 * 3. `dev stop --json` → clean stop.
 *
 * The Round-4 (8d6c448) diff audit found NO stdout-swallowing early return
 * in the CLI: the JSON envelope is written synchronously via
 * `writeJsonData` before `runCli` resolves, the 11D drain barrier flushes
 * the pipe before exit, and trace lines go to STDERR only.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-dev-cli-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

const CLI_BIN = join(__dirname, "..", "..", "dist", "bin.mjs");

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

/** Builds a canvas project with a stand-in `next` bin and no browser open. */
function canvas(): { root: string; port: number; env: NodeJS.ProcessEnv } {
  const root = join(tempRoot, `canvas-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(root, "node_modules", "next", "bin"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "canvas", private: true, dependencies: { next: "16.5.3" } }),
  );
  writeFileSync(
    join(root, "node_modules", "next", "package.json"),
    JSON.stringify({ name: "next", version: "16.5.3", bin: { next: "bin/next.js" } }),
  );
  writeFileSync(join(root, "node_modules", "next", "bin", "next.js"), FAKE_NEXT_SERVE);
  return {
    root,
    port: 39_201 + Math.floor(Math.random() * 60),
    env: { ...process.env, ORION_NO_OPEN: "1", CI: "true" },
  };
}

function runCli(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 90_000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("orion dev subprocess contract (Task 11I FIX 3)", () => {
  it("start --json prints a clean envelope; status sees it alive; stop stops it", () => {
    const { root, port, env } = canvas();

    // ── Subprocess 1: dev start --json ──────────────────────────────────
    const start = runCli(["dev", "start", "--json", "--port", String(port)], root, env);
    expect(start.status).toBe(0);
    // The ENTIRE stdout is ONE parseable JSON envelope (zero stray bytes).
    const startEnvelope = JSON.parse(start.stdout.trim()) as {
      ok: boolean;
      command: string;
      data: {
        pid: number | null;
        url: string;
        port: number;
        trace: { step: string; ok: boolean }[];
      };
    };
    expect(startEnvelope.ok).toBe(true);
    expect(startEnvelope.command).toBe("dev start");
    expect(startEnvelope.data.pid).toBeGreaterThan(0);
    expect(startEnvelope.data.url).toBe(`http://127.0.0.1:${port}`);
    expect(startEnvelope.data.port).toBe(port);
    // The Task 10H launch trace rides the envelope as `trace` (stderr gets
    // the human `◆` rendering) — every step green, in order. ORION_NO_OPEN
    // records a browser_open step with the guard notice (opened: false).
    const stepNames = startEnvelope.data.trace.map((entry) => entry.step);
    expect(stepNames).toEqual([
      "port_select",
      "server_boot",
      "http_ready",
      "browser_open",
      "app_verified",
    ]);
    for (const entry of startEnvelope.data.trace) {
      expect(entry.ok).toBe(true);
    }

    // ── Subprocess 2: dev status --json (the detached server SURVIVED the
    // first process's exit — the direct detached spawn contract) ────────
    const status = runCli(["dev", "status", "--json"], root, env);
    expect(status.status).toBe(0);
    const statusEnvelope = JSON.parse(status.stdout.trim()) as {
      ok: boolean;
      command: string;
      data: { running: boolean; healthy: boolean | null; pid: number | null; url: string | null };
    };
    expect(statusEnvelope.data.running).toBe(true);
    expect(statusEnvelope.data.healthy).toBe(true);
    expect(statusEnvelope.data.pid).toBe(startEnvelope.data.pid);

    // ── Subprocess 3: dev stop --json ───────────────────────────────────
    const stop = runCli(["dev", "stop", "--json"], root, env);
    expect(stop.status).toBe(0);
    const stopEnvelope = JSON.parse(stop.stdout.trim()) as {
      ok: boolean;
      data: { stopped: boolean; pid: number | null };
    };
    expect(stopEnvelope.data.stopped).toBe(true);
    expect(stopEnvelope.data.pid).toBe(startEnvelope.data.pid);

    // A post-stop status reports no running server.
    const after = runCli(["dev", "status", "--json"], root, env);
    const afterEnvelope = JSON.parse(after.stdout.trim()) as {
      data: { running: boolean };
    };
    expect(afterEnvelope.data.running).toBe(false);
  }, 120_000);
});
