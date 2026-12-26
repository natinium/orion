import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { resolveProjectBinJs } from "@orionstack/exec";

/**
 * `DevServerSupervisor` (Task 10B STEP 5) + detached lifecycle (Task 10E
 * STEP 5) — boots `next dev --turbopack` under a cleanly-owned process tree
 * so `orion dev`, `orion build --watch` AND `orion dev start` stream/paint
 * every Decision Loop iteration live via HMR while never leaving an
 * orphaned dev server behind.
 *
 * - POSIX: the child spawns in its own process GROUP (`detached: true`) and
 *   termination kills `-pid` (the whole tree).
 * - Windows: termination runs `taskkill /pid <pid> /t /f`.
 * - `probeHealth(route)` checks HTTP 200 AND the absence of Next's
 *   `__next_error__` / `NEXT_HTTP_ERROR_FALLBACK` error markers, so a
 *   pretty-but-broken page never counts as healthy.
 * - `orion dev start` additionally runs the server DETACHED (pid file
 *   `.orion/dev.pid`, logs `.orion/dev.log`), polls until HTTP 200, optionally
 *   opens the OS default browser (skipped under `CI=true` / `ORION_NO_OPEN`)
 *   and returns immediately — coding agents never hang.
 */

/** Default dev-server port. */
export const DEFAULT_DEV_PORT = 3000;

/** Health-probe timeout for the initial boot poll (ms). */
export const DEV_BOOT_TIMEOUT_MS = 120_000;

/** Poll interval while waiting for the server to come up (ms). */
const BOOT_POLL_MS = 500;

/** Project-relative pid/log files for the detached dev server (10E STEP 5). */
export const DEV_PID_FILE = ".orion/dev.pid";
export const DEV_LOG_FILE = ".orion/dev.log";

/** Body markers that indicate a Next.js error surface. */
const NEXT_ERROR_MARKERS = ["__next_error__", "NEXT_HTTP_ERROR_FALLBACK"] as const;

export interface DevServerOptions {
  /** Absolute project root running `pnpm dev`. */
  readonly projectRoot: string;
  /** Port to pass through (`--port`); default 3000. */
  readonly port?: number;
  /** Boot timeout override (ms) — tests shrink this. */
  readonly bootTimeoutMs?: number;
  /** Stream child output to this sink (defaults to process.stderr). */
  readonly onLog?: (line: string) => void;
}

export interface DevServerHealth {
  readonly ok: boolean;
  readonly status: number;
  readonly hasNextErrorOverlay: boolean;
  readonly snippet?: string;
}

export interface DevServerSupervisor {
  readonly port: number;
  readonly url: string;
  /** Probes one route for HTTP 200 without Next error markers. */
  probeHealth(route?: string): Promise<DevServerHealth>;
  /** Kills the whole process tree (idempotent). */
  stop(): Promise<void>;
}

/** Extracts the last meaningful stderr lines for diagnostics. */
function tail(text: string, lines: number): string {
  return text
    .split("\n")
    .filter((entry) => entry.trim() !== "")
    .slice(-lines)
    .join("\n");
}

/** True when the fetch failure means "not up yet" (vs. a hard error). */
function isConnectionRefused(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && /fetch failed|ECONNREFUSED|EADDRNOTAVAIL/i.test(error.message))
  );
}

/**
 * Boots the dev server and resolves once `http://127.0.0.1:<port>` answers
 * with HTTP 200. Throws a typed OrionError with the captured stderr tail on
 * timeout or port-busy failures.
 */
export async function startDevServer(options: DevServerOptions): Promise<DevServerSupervisor> {
  const port = options.port ?? DEFAULT_DEV_PORT;
  const url = `http://127.0.0.1:${port}`;
  const onLog = options.onLog ?? ((line: string) => process.stderr.write(`${line}\n`));
  const bootTimeoutMs = options.bootTimeoutMs ?? DEV_BOOT_TIMEOUT_MS;

  // A canvas project always carries a package.json — a directory without one
  // is not an app, and `next` resolution must not silently walk ancestor
  // node_modules trees (deterministic CONFIG_INVALID beats a stray spawn).
  if (!existsSync(join(options.projectRoot, "package.json"))) {
    throw new OrionError(
      "`orion dev` needs a project (package.json) in this directory — run `orion init` first.",
      {
        code: "CONFIG_INVALID",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion init my-app",
      },
    );
  }
  // The official `next` JS bin is resolved straight from the project's own
  // node_modules and run with process.execPath (shell:false) — the Task 10D
  // cross-OS policy: no `pnpm dev` indirection, no .cmd shim lookups, no
  // [DEP0190] warnings.
  const nextBin = resolveProjectBinJs(options.projectRoot, "next", "next");
  if (nextBin === undefined) {
    throw new OrionError(
      "The `next` package is not installed in this project — run the project's package-manager install first.",
      {
        code: "CONFIG_INVALID",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion init my-app (or install dependencies in this directory)",
      },
    );
  }
  const child: ChildProcess = spawn(process.execPath, [nextBin, "dev", "--port", String(port)], {
    cwd: options.projectRoot,
    shell: false,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NEXT_DEV_PORT: String(port) },
  });

  let captured = "";
  let spawnError: Error | undefined;
  child.on("error", (error) => {
    spawnError = error;
  });
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    captured += chunk;
    onLog(chunk.replace(/\n$/, ""));
  });
  child.stderr?.on("data", (chunk: string) => {
    captured += chunk;
    onLog(chunk.replace(/\n$/, ""));
  });

  const startedAt = Date.now();
  for (;;) {
    if (spawnError !== undefined) {
      await stopDevServerProcess(child);
      throw new OrionError(`The dev server could not be spawned: ${spawnError.message}`, {
        code: "INTERNAL_ERROR",
        details: { port, tail: tail(captured, 12) },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      });
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new OrionError("The dev server exited during boot.", {
        code: "INTERNAL_ERROR",
        details: { exitCode: child.exitCode, tail: tail(captured, 12) },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      });
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        break;
      }
    } catch (error) {
      if (!isConnectionRefused(error) && Date.now() - startedAt > bootTimeoutMs) {
        break;
      }
    }
    if (Date.now() - startedAt > bootTimeoutMs) {
      await stopDevServerProcess(child);
      throw new OrionError(
        `The dev server did not answer 200 on ${url} within ${Math.round(bootTimeoutMs / 1000)}s (port busy or slow boot).`,
        {
          code: "INTERNAL_ERROR",
          details: { port, tail: tail(captured, 12) },
          exitCode: EXIT_CODES.RUNTIME_ERROR,
        },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, BOOT_POLL_MS));
  }

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    await stopDevServerProcess(child);
  };

  return {
    port,
    url,
    probeHealth: async (route = "/") =>
      probeHealthUrl(`${url}${route.startsWith("/") ? route : `/${route}`}`),
    stop,
  };
}

/** Probes one URL for 200 + absence of Next error markers. */
export async function probeHealthUrl(target: string): Promise<DevServerHealth> {
  try {
    const response = await fetch(target);
    const body = await response.text();
    const hasNextErrorOverlay = NEXT_ERROR_MARKERS.some((marker) => body.includes(marker));
    return {
      ok: response.status === 200 && !hasNextErrorOverlay,
      status: response.status,
      hasNextErrorOverlay,
      snippet: body.slice(0, 400),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      hasNextErrorOverlay: false,
      snippet: error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400),
    };
  }
}

/** Kills a dev-server child across platforms (process tree, not just pid). */
export async function stopProcessTree(child: ChildProcess): Promise<void> {
  return stopDevServerProcess(child);
}

async function stopDevServerProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    if (process.platform === "win32") {
      // taskkill is a real .exe — spawn it directly (shell:false); the old
      // `shell: true` + args form triggered Node 24 [DEP0190].
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        shell: false,
        stdio: "ignore",
      });
      resolve();
    } else {
      try {
        process.kill(-(child.pid ?? 0), "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
      // Hard timeout guard — never hang the CLI on a wedged child.
      setTimeout(resolve, 3_000).unref();
    }
  });
}

// ── Detached lifecycle (Task 10E STEP 5): start --open / stop / status ────

/** Outcome of one `orion dev start`. */
export interface DetachedDevServerStart {
  readonly url: string;
  readonly pid: number | undefined;
  readonly logPath: string;
  /** True when a healthy server was already running (no duplicate spawn). */
  readonly alreadyRunning: boolean;
  /** True when the OS default browser was launched (requires `open`). */
  readonly opened: boolean;
}

/** Injectable behaviors for deterministic tests. */
export interface DetachedDevServerDeps {
  readonly spawnImpl?: typeof spawn;
  readonly probeImpl?: typeof probeHealthUrl;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Reads the recorded detached-server pid, or undefined. */
export function readDevPid(projectRoot: string): number | undefined {
  const path = join(projectRoot, DEV_PID_FILE);
  if (!existsSync(path)) {
    return undefined;
  }
  const raw = readFileSync(path, "utf8").trim().split(":")[0] ?? "";
  const pid = Number.parseInt(raw, 10);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** Reads the recorded detached-server port (defaults to 3000). */
export function readDevPort(projectRoot: string): number {
  const path = join(projectRoot, DEV_PID_FILE);
  if (!existsSync(path)) {
    return DEFAULT_DEV_PORT;
  }
  const raw = readFileSync(path, "utf8").trim().split(":")[1] ?? "";
  const port = Number.parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_DEV_PORT;
}

/** True when the pid exists as a live process (signal 0 probe). */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when a detached dev server recorded in `.orion/dev.pid` is STILL
 * alive (Task 10G STEP 4): `orion build` auto-enables progressive live HMR
 * waves when this returns true, so running a build right after
 * `orion dev start --open` paints the 4-wave assembly in the open browser.
 */
export function isDevServerPidAlive(projectRoot: string): boolean {
  const pid = readDevPid(projectRoot);
  return pid !== undefined && isPidAlive(pid);
}

/**
 * Opens `url` in the OS default browser — cross-OS, zero DEP0190:
 * win32 `cmd.exe /d /s /c start "" <url>` (arg-array spawn, shell:false),
 * macOS `open <url>`, Linux `xdg-open <url>`. The child is unref'd and
 * never blocks the CLI. Skipped entirely under `CI=true`/`ORION_NO_OPEN`.
 */
export async function openInBrowser(
  url: string,
  deps: DetachedDevServerDeps = {},
): Promise<boolean> {
  const env = deps.env ?? process.env;
  if (env["CI"] === "true" || env["ORION_NO_OPEN"] === "true") {
    return false;
  }
  const spawnImpl = deps.spawnImpl ?? spawn;
  const child =
    process.platform === "win32"
      ? spawnImpl("cmd.exe", ["/d", "/s", "/c", "start", "", url], {
          shell: false,
          detached: true,
          stdio: "ignore",
        })
      : process.platform === "darwin"
        ? spawnImpl("open", [url], { shell: false, detached: true, stdio: "ignore" })
        : spawnImpl("xdg-open", [url], { shell: false, detached: true, stdio: "ignore" });
  child.unref?.();
  return true;
}

/**
 * Starts the dev server DETACHED: `next dev --turbopack` spawned with
 * `detached: true` + unref'd, stdout/stderr appended to `.orion/dev.log`,
 * pid written to `.orion/dev.pid`, health polled until 200 (bounded). An
 * already-running healthy server is reported with `alreadyRunning: true`
 * instead of spawning a duplicate.
 */
export async function startDetachedDevServer(
  options: {
    readonly projectRoot: string;
    readonly port?: number;
    readonly open?: boolean;
    readonly bootTimeoutMs?: number;
  },
  deps: DetachedDevServerDeps = {},
): Promise<DetachedDevServerStart> {
  const projectRoot = options.projectRoot;
  const port = options.port ?? DEFAULT_DEV_PORT;
  const url = `http://127.0.0.1:${port}`;
  const logPath = join(projectRoot, DEV_LOG_FILE);
  const probe = deps.probeImpl ?? probeHealthUrl;

  if (!existsSync(join(projectRoot, "package.json"))) {
    throw new OrionError(
      "`orion dev start` needs a project (package.json) in this directory — run `orion init` first.",
      {
        code: "CONFIG_INVALID",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion init my-app",
      },
    );
  }

  // Already-running fast path: recorded pid alive AND answering 200.
  const recordedPid = readDevPid(projectRoot);
  const recordedPort = readDevPort(projectRoot);
  const recordedUrl = `http://127.0.0.1:${recordedPort}`;
  if (recordedPid !== undefined && isPidAlive(recordedPid) && (await probe(recordedUrl)).ok) {
    const opened = options.open === true ? await openInBrowser(recordedUrl, deps) : false;
    return {
      url: recordedUrl,
      pid: recordedPid,
      logPath,
      alreadyRunning: true,
      opened,
    };
  }

  // Stale pid file (dead process or dead server) — clean slate. A live pid
  // whose probe fails gets killed first so the port is free for the new spawn.
  if (recordedPid !== undefined) {
    if (isPidAlive(recordedPid)) {
      await killPidTree(recordedPid, deps);
      // Give the OS a beat to release the port.
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
  }

  const nextBin = resolveProjectBinJs(projectRoot, "next", "next");
  if (nextBin === undefined) {
    throw new OrionError(
      "The `next` package is not installed in this project — run the project's package-manager install first.",
      {
        code: "CONFIG_INVALID",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion init my-app (or install dependencies in this directory)",
      },
    );
  }

  const spawnImpl = deps.spawnImpl ?? spawn;
  // The pid file + log file live under .orion/ — the detached boot must work
  // on canvases that have never run a build yet (no .orion dir exists).
  mkdirSync(join(projectRoot, ".orion"), { recursive: true });
  const logFd = openSync(logPath, "a");
  const child = spawnImpl(
    process.execPath,
    [nextBin, "dev", "--turbopack", "--port", String(port)],
    {
      cwd: projectRoot,
      shell: false,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, NEXT_DEV_PORT: String(port), NEXT_TURBOPACK: "1" },
    },
  );
  const pid = child.pid;
  writeFileSync(join(projectRoot, DEV_PID_FILE), `${pid ?? -1}:${port}\n`, "utf8");
  child.unref?.();

  const bootTimeoutMs = options.bootTimeoutMs ?? DEV_BOOT_TIMEOUT_MS;
  const startedAt = Date.now();
  for (;;) {
    if (pid !== undefined && !isPidAlive(pid)) {
      rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
      throw new OrionError("The detached dev server exited during boot (see .orion/dev.log).", {
        code: "INTERNAL_ERROR",
        details: { port, logPath },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      });
    }
    const health = await probe(url);
    if (health.ok) {
      break;
    }
    if (Date.now() - startedAt > bootTimeoutMs) {
      if (pid !== undefined) {
        await killPidTree(pid, deps);
      }
      rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
      throw new OrionError(
        `The detached dev server did not answer 200 on ${url} within ${Math.round(bootTimeoutMs / 1000)}s (see .orion/dev.log).`,
        {
          code: "INTERNAL_ERROR",
          details: { port, logPath },
          exitCode: EXIT_CODES.RUNTIME_ERROR,
        },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, BOOT_POLL_MS));
  }

  const opened = options.open === true ? await openInBrowser(url, deps) : false;
  return { url, pid, logPath, alreadyRunning: false, opened };
}

/** Kills a pid's whole process tree across platforms (pid-file based). */
async function killPidTree(pid: number, deps: DetachedDevServerDeps = {}): Promise<void> {
  const spawnImpl = deps.spawnImpl ?? spawn;
  if (process.platform === "win32") {
    // taskkill is a real .exe — spawn it directly (shell:false), zero DEP0190.
    spawnImpl("taskkill", ["/pid", String(pid), "/t", "/f"], { shell: false, stdio: "ignore" });
    return;
  }
  try {
    // Detached POSIX children are their own group leader: kill the GROUP.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** Outcome of one `orion dev stop`. */
export interface DetachedDevServerStop {
  readonly stopped: boolean;
  readonly pid?: number;
}

/** Stops the detached dev server recorded in `.orion/dev.pid` (idempotent). */
export async function stopDetachedDevServer(
  projectRoot: string,
  deps: DetachedDevServerDeps = {},
): Promise<DetachedDevServerStop> {
  const pid = readDevPid(projectRoot);
  if (pid === undefined) {
    return { stopped: false };
  }
  if (isPidAlive(pid)) {
    await killPidTree(pid, deps);
  }
  rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
  return { stopped: true, pid };
}

/** Outcome of one `orion dev status` probe. */
export interface DetachedDevServerStatus {
  readonly running: boolean;
  readonly pid?: number;
  readonly url?: string;
  /** HTTP 200 without Next error markers (only when running). */
  readonly healthy?: boolean;
}

/** Reports the detached dev server state: pid file + liveness + health. */
export async function devServerStatus(
  projectRoot: string,
  deps: DetachedDevServerDeps = {},
): Promise<DetachedDevServerStatus> {
  const pid = readDevPid(projectRoot);
  if (pid === undefined || !isPidAlive(pid)) {
    return { running: false };
  }
  const url = `http://127.0.0.1:${readDevPort(projectRoot)}`;
  const probe = deps.probeImpl ?? probeHealthUrl;
  const health = await probe(url);
  return { running: true, pid, url, healthy: health.ok };
}
