import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildDevLauncherSource } from "../dev-server";

/**
 * Task 11G BUG 1 — the generated `.orion/dev-launcher.mjs` wrapper is
 * EXECUTED here against a tiny stand-in HTTP server: the Windows dogfood
 * crashed the launcher with `ReferenceError: writeFileSync is not defined`
 * the moment `next dev` booted, because the launcher used `writeFileSync`
 * for its PID file without importing it. These tests prove the REAL
 * generated source runs: no ReferenceError, PID file written with the REAL
 * child PID, log receives the child's output, and teardown kills cleanly.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-dev-launcher-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

/** Spawns `node launcher.mjs` and resolves once the PID file exists. */
function runLauncher(launcherPath: string): Promise<{ stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [launcherPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ stderr, code }));
  });
}

/** Waits for `predicate()` with a deadline (50ms poll). */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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

describe("dev-launcher execution (Task 11G BUG 1)", () => {
  it("executes cleanly: PID file written, log receives child output, no ReferenceError", async () => {
    // Stand-in for `next dev`: an HTTP server that logs a ready line. The
    // launcher passes ["dev", "--turbopack", "--port", <port>] as argv.
    const port = 39_771 + Math.floor(Math.random() * 100);
    const serverScript = join(tempRoot, "fake-next-dev.mjs");
    writeFileSync(
      serverScript,
      [
        `import http from "node:http";`,
        `const portFlag = process.argv.indexOf("--port");`,
        `const port = Number(process.argv[portFlag + 1]);`,
        `const server = http.createServer((_req, res) => {`,
        `  res.writeHead(200);`,
        `  res.end("ok");`,
        `});`,
        `server.listen(port, "127.0.0.1", () => {`,
        `  console.log("fake-next-dev ready on port " + port);`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );

    const projectRoot = join(tempRoot, "project");
    const logPath = join(projectRoot, ".orion", "dev.log");
    const pidFilePath = join(projectRoot, ".orion", "dev-launcher-pid.txt");
    const launcherPath = join(projectRoot, ".orion", "dev-launcher.mjs");
    const launcherSource = buildDevLauncherSource({
      projectRoot,
      nextBin: serverScript,
      port,
      logPath,
      pidFilePath,
    });

    // The BUG 1 fix lives in THIS source: the launcher's own fs import list.
    expect(launcherSource).toContain(
      'import { closeSync, openSync, writeFileSync } from "node:fs";',
    );

    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(launcherPath, launcherSource, "utf8");
    const { stderr, code } = await runLauncher(launcherPath);

    expect(stderr).not.toContain("ReferenceError");
    expect(code).toBe(0);

    await waitFor(() => existsSync(pidFilePath), "the launcher PID file");
    const pid = Number.parseInt(readFileSync(pidFilePath, "utf8").trim(), 10);
    expect(Number.isFinite(pid) && pid > 0).toBe(true);
    expect(pidAlive(pid)).toBe(true);

    await waitFor(
      () => existsSync(logPath) && readFileSync(logPath, "utf8").includes("fake-next-dev ready"),
      "the dev log ready line",
    );
    expect(readFileSync(logPath, "utf8")).toContain(`ready on port ${port}`);

    // Teardown: kill the REAL child the launcher spawned — cleanly.
    process.kill(pid, "SIGTERM");
    await waitFor(() => !pidAlive(pid), "the fake dev server to exit");
    expect(pidAlive(pid)).toBe(false);
  });
});
