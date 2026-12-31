import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { EXIT_CODES, OrionError, type OrionErrorCode } from "@orionstack/core";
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

/** HTTP fallback-probe timeout for one port candidate (ms, Task 10H STEP 1). */
const PORT_HTTP_PROBE_TIMEOUT_MS = 150;

/** How many log lines a failure carries for instant debugging (10H STEP 1). */
const FAILURE_LOG_LINES = 15;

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
  /**
   * Task 10H STEP 1: refuse to advance to the next free port — fail with
   * `PORT_IN_USE` instead. Default (false) auto-increments onto the first
   * conflict-free port so a busy 3000 never kills the boot.
   */
  readonly strictPort?: boolean;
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

/** Reads the last meaningful lines of a log file (missing file → hint). */
function logTail(path: string, lines = FAILURE_LOG_LINES): string {
  try {
    return tail(readFileSync(path, "utf8"), lines);
  } catch {
    return `(log file not readable yet: ${path})`;
  }
}

// ── Dual-stack incremental port selection (Task 10H STEP 1) ─────────────

/** Outcome of one incremental port scan. */
export interface PortScanResult {
  /** The selected (conflict-free) port. */
  readonly port: number;
  /** The port the caller originally asked for. */
  readonly requestedPort: number;
  /** Busy candidates skipped in order (`3000, 3001, ...`). */
  readonly skippedBusyPorts: readonly number[];
}

/** Injectable behaviors for deterministic port-scan tests. */
export interface FindAvailablePortDeps {
  /** Fetch override for the HTTP fallback probes (tests). */
  readonly fetchImpl?: typeof fetch;
}

/**
 * True when binding `host:port` succeeds cleanly (instant TCP conflict
 * check). Returns `"unsupported"` when the host family does not exist on
 * this machine (e.g. no IPv6) — that must NOT count as busy.
 */
function canBindTcp(host: string, port: number): Promise<boolean | "unsupported"> {
  return new Promise((resolve) => {
    const server = createTcpServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      server.close();
      resolve(error.code === "EADDRNOTAVAIL" ? "unsupported" : false);
    });
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

/**
 * Check B (Task 10H STEP 1): probes BOTH loopback stacks with a short
 * 150ms timeout — a server bound to ANY interface (even one the TCP bind
 * check cannot see, e.g. an IPv6-loopback-only listener) answers here and
 * marks the port busy. ANY HTTP response (any status) counts as busy.
 */
async function portHasHttpListener(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  for (const url of [`http://127.0.0.1:${port}/`, `http://[::1]:${port}/`]) {
    try {
      await fetchImpl(url, { signal: AbortSignal.timeout(PORT_HTTP_PROBE_TIMEOUT_MS) });
      return true;
    } catch {
      // Connection refused / timeout → this probe found no listener.
    }
  }
  return false;
}

/** True when `port` is occupied by ANY listener (dual-stack, Task 10H STEP 1). */
async function isPortBusy(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  // Check A — instant TCP bind on the wildcard stacks. A clean bind means
  // no listener holds the port on that family; EADDRINUSE/EACCES = busy.
  const v4 = await canBindTcp("0.0.0.0", port);
  if (v4 === false) {
    return true;
  }
  const v6 = await canBindTcp("::", port);
  if (v6 === false) {
    return true;
  }
  // Check B — HTTP probe fallback for listeners the bind check cannot see.
  return portHasHttpListener(port, fetchImpl);
}

/**
 * Task 10H STEP 1 — dual-stack incremental port selection: scans from
 * `startPort` (`3000, 3001, 3002, ...`) and returns the FIRST conflict-free
 * port. Both checks run per candidate: (A) a clean `net.createServer` bind
 * on `0.0.0.0` AND `::` (EADDRINUSE / EACCES = busy), then (B) HTTP probes
 * of `http://127.0.0.1:<P>/` and `http://[::1]:<P>/` with a 150ms timeout —
 * any responder (even on another interface) marks the port busy. Passing
 * `next dev --port 3000` while 3000 is held by another app previously
 * disabled Next's own auto-increment and crashed with EADDRINUSE; this
 * scan restores true incremental selection at the Orion level.
 */
export async function findAvailablePort(
  startPort: number = DEFAULT_DEV_PORT,
  maxAttempts = 50,
  deps: FindAvailablePortDeps = {},
): Promise<PortScanResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const skippedBusyPorts: number[] = [];
  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const candidate = startPort + offset;
    if (await isPortBusy(candidate, fetchImpl)) {
      skippedBusyPorts.push(candidate);
      continue;
    }
    return { port: candidate, requestedPort: startPort, skippedBusyPorts };
  }
  throw new OrionError(
    `No free dev-server port found in ${startPort}..${startPort + maxAttempts - 1}.`,
    {
      code: "PORT_IN_USE",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      details: { startPort, maxAttempts, skippedBusyPorts },
      fixCommand: `orion dev start --port ${startPort + maxAttempts}`,
    },
  );
}

/**
 * Resolves the ACTUAL boot port (Task 10H STEP 1): `strictPort` re-checks
 * the requested port and fails with `PORT_IN_USE` + an exact hint when it
 * is busy; otherwise `findAvailablePort` advances to the first free port.
 */
async function resolveDevPort(
  requested: number,
  strictPort: boolean,
  fetchImpl?: typeof fetch,
): Promise<PortScanResult> {
  if (!strictPort) {
    return findAvailablePort(requested, 50, fetchImpl === undefined ? {} : { fetchImpl });
  }
  const busy = await isPortBusy(requested, fetchImpl ?? fetch);
  if (busy) {
    throw new OrionError(
      `Port ${requested} is already in use by another process (--strict-port refuses to advance).`,
      {
        code: "PORT_IN_USE",
        exitCode: EXIT_CODES.RUNTIME_ERROR,
        details: { requestedPort: requested, strictPort: true },
        fixCommand: `orion dev start --port ${requested + 1} (or drop --strict-port)`,
      },
    );
  }
  return { port: requested, requestedPort: requested, skippedBusyPorts: [] };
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
  const requestedPort = options.port ?? DEFAULT_DEV_PORT;
  const scan = await resolveDevPort(requestedPort, options.strictPort === true);
  const port = scan.port;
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
    windowsHide: true,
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
      // Task 10H STEP 1 — CRITICAL INVARIANT: a response from ANOTHER app on
      // this port must never read as our readiness. The child exiting is the
      // hard truth; fail immediately with the captured output tail.
      throw new OrionError(
        `The dev server process exited during boot (exit ${child.exitCode ?? child.signalCode}) — never trust a 200 from another app.`,
        {
          code: "DEV_SERVER_EXITED",
          exitCode: EXIT_CODES.RUNTIME_ERROR,
          details: { exitCode: child.exitCode, tail: tail(captured, FAILURE_LOG_LINES) },
        },
      );
    }
    try {
      // Task 10H STEP 1: readiness = HTTP 200 AND no Next error markers in
      // the body (a pretty-but-broken page is not a healthy boot).
      const health = await probeHealthUrl(url);
      if (health.ok) {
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

  if (scan.skippedBusyPorts.length > 0) {
    onLog(
      `port ${scan.requestedPort} busy (${scan.skippedBusyPorts.join(", ")}) — dev server selected ${port}`,
    );
  }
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
  /** The port the caller originally asked for (Task 10H STEP 1). */
  readonly requestedPort: number;
  /** The port actually serving (Task 10H STEP 1). */
  readonly port: number;
  /** Busy candidates skipped during incremental selection (10H STEP 1). */
  readonly skippedBusyPorts: readonly number[];
  /** Ordered step-by-step launch trace (Task 10H STEP 1). */
  readonly trace: readonly DevStartStep[];
}

/** Injectable behaviors for deterministic tests. */
export interface DetachedDevServerDeps {
  readonly spawnImpl?: typeof spawn;
  readonly probeImpl?: typeof probeHealthUrl;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Fetch override for the port-scan HTTP probes (tests). */
  readonly fetchImpl?: typeof fetch;
  /** Platform override so the win32 opener chain is testable offline. */
  readonly platform?: NodeJS.Platform;
}

// ── Step-by-step launch trace (Task 10H STEP 1) ─────────────────────────

/** One structured `orion dev start --json` trace step. */
export type DevStartStep =
  | {
      readonly step: "port_select";
      readonly ok: boolean;
      readonly port: number;
      readonly requestedPort: number;
      readonly skippedBusyPorts: readonly number[];
      readonly ms: number;
    }
  | {
      readonly step: "server_boot";
      readonly ok: boolean;
      readonly pid?: number;
      readonly logPath: string;
      readonly ms: number;
    }
  | {
      readonly step: "http_ready";
      readonly ok: boolean;
      readonly url: string;
      readonly status: number;
      readonly ms: number;
    }
  | {
      readonly step: "browser_open";
      readonly ok: boolean;
      readonly opened: boolean;
      readonly opener?: string;
      readonly error?: string;
      readonly ms: number;
    }
  | {
      readonly step: "app_verified";
      readonly ok: boolean;
      readonly url: string;
      readonly hasErrorOverlay: boolean;
      readonly ms: number;
    };

/** Reads `failedStep` off a trace (first non-ok step), if any. */
export function failedTraceStep(trace: readonly DevStartStep[]): string | undefined {
  return trace.find((step) => step.ok !== true)?.step;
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

/** Recorded detached-server endpoint: live pid + its port. */
export interface DevServerEndpoint {
  readonly pid: number;
  readonly port: number;
}

/**
 * Reads `.orion/dev.pid` and returns `{ pid, port }` ONLY when the recorded
 * process is still alive (Task 10H STEP 1) — `undefined` for a missing,
 * unparseable or stale record. Callers must ALWAYS health-probe the port
 * too: pid liveness and HTTP liveness are different truths.
 */
export function readDevServerEndpoint(projectRoot: string): DevServerEndpoint | undefined {
  const pid = readDevPid(projectRoot);
  if (pid === undefined || !isPidAlive(pid)) {
    return undefined;
  }
  return { pid, port: readDevPort(projectRoot) };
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

/** Structured browser-launch outcome (Task 10H STEP 1). */
export interface BrowserOpenResult {
  /** True when a browser opener was spawned for `url`. */
  readonly opened: boolean;
  /** Which opener ran (`cmd start` / `explorer.exe` / `rundll32` / `open` / `xdg-open`). */
  readonly opener?: string;
  /** Human failure text when every opener failed (or the run was guarded). */
  readonly error?: string;
}

/**
 * Task 11J STEP 1 — strict opener URL contract: ONLY loopback dev-server
 * URLs (`http://127.0.0.1:<port>` / `http://localhost:<port>`) may spawn a
 * browser. Anything else (a file path, an arbitrary scheme, a remote host)
 * is refused BEFORE any process is created.
 */
function isValidDevServerUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      parsed.port !== "" &&
      parsed.pathname === "/"
    );
  } catch {
    return false;
  }
}

/**
 * Opens `url` in the OS default browser — cross-OS, zero console windows
 * (Task 11J STEP 1): Windows NEVER touches `cmd.exe` (`start` allocates a
 * console — the blank-terminal-popup bug). The win32 chain is
 * `rundll32.exe url.dll,FileProtocolHandler <url>` then
 * `explorer.exe <url>` — both GUI-subsystem binaries that never allocate a
 * console. macOS `open <url>`, Linux `xdg-open <url>`. Every spawn is
 * `{ detached, stdio: "ignore", windowsHide }` + unref'd and never blocks
 * the CLI. The URL must strictly parse as a loopback dev-server URL —
 * anything else refuses BEFORE spawning. Skipped entirely under
 * `CI=true`/`ORION_NO_OPEN=1`.
 */
export async function openInBrowser(
  url: string,
  deps: DetachedDevServerDeps = {},
): Promise<BrowserOpenResult> {
  const env = deps.env ?? process.env;
  if (env["CI"] === "true" || env["ORION_NO_OPEN"] === "true") {
    return { opened: false, error: "skipped (CI=true/ORION_NO_OPEN=1)" };
  }
  if (!isValidDevServerUrl(url)) {
    return {
      opened: false,
      error:
        "refused: only http://127.0.0.1:<port>/ or http://localhost:<port>/ may open a browser",
    };
  }
  const spawnImpl = deps.spawnImpl ?? spawn;
  if ((deps.platform ?? process.platform) === "win32") {
    const attempts: { opener: string; file: string; args: readonly string[] }[] = [
      {
        opener: "rundll32",
        file: "rundll32.exe",
        args: ["url.dll,FileProtocolHandler", url],
      },
      { opener: "explorer.exe", file: "explorer.exe", args: [url] },
    ];
    let lastError = "unknown failure";
    for (const attempt of attempts) {
      const outcome = await spawnAndObserve(attempt.file, attempt.args, spawnImpl);
      if (outcome === undefined) {
        return { opened: true, opener: attempt.opener };
      }
      lastError = outcome;
    }
    return { opened: false, error: `all Windows openers failed: ${lastError}` };
  }
  const attempt =
    (deps.platform ?? process.platform) === "darwin"
      ? { opener: "open", file: "open", args: [url] }
      : { opener: "xdg-open", file: "xdg-open", args: [url] };
  const outcome = await spawnAndObserve(attempt.file, attempt.args, spawnImpl);
  return outcome === undefined
    ? { opened: true, opener: attempt.opener }
    : { opened: false, error: `${attempt.opener}: ${outcome}` };
}

/**
 * Spawns (detached, unref'd) and awaits ONLY the spawn outcome: resolves
 * `undefined` when the process started, or the error text on a spawn
 * failure (ENOENT etc.). The browser process itself is never waited on.
 */
function spawnAndObserve(
  file: string,
  args: readonly string[],
  spawnImpl: typeof spawn,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawnImpl(file, [...args], {
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    const done = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(error === undefined ? undefined : error.message);
    };
    child.once("error", done);
    // A successfully spawned opener may never emit anything — settle after
    // a beat so the CLI never waits on the user's browser.
    const timer = setTimeout(() => done(), 1_000);
    timer.unref?.();
    child.unref?.();
  });
}

/** Inputs for the Windows WMI dev-server bootstrap. */
export interface Win32DevBootstrapArgs {
  /** Absolute project root (the `cwd` the dev server runs in). */
  readonly projectRoot: string;
  /** Absolute path of the resolved `next` bin JS. */
  readonly nextBin: string;
  /** The SELECTED dev port. */
  readonly port: number;
  /** Absolute path of the dev log the bootstrap appends to. */
  readonly logPath: string;
  /** Absolute path of the boot PID file the bootstrap writes. */
  readonly pidFilePath: string;
}

/**
 * Task 11J STEP 1 — the Windows WMI bootstrapper source. A tiny `node -e`
 * script that opens the dev log for append, spawns the REAL dev server
 * (detached, windowsHide, stdio into the log), writes the REAL child PID
 * for the CLI's poll, and exits — leaving ZERO handles back to the CLI.
 * Exported so tests pin its exact contract (escape-safe, no cmd.exe).
 */
export function buildWin32DevBootstrapScript(args: Win32DevBootstrapArgs): string {
  return [
    `import { spawn } from "node:child_process";`,
    `import { closeSync, openSync, writeFileSync } from "node:fs";`,
    `const logFd = openSync(${JSON.stringify(args.logPath)}, "a");`,
    `const child = spawn(process.execPath, [${JSON.stringify(args.nextBin)}, "dev", "--turbopack", "--port", String(${args.port})], {`,
    `  cwd: ${JSON.stringify(args.projectRoot)},`,
    `  shell: false,`,
    `  detached: true,`,
    `  windowsHide: true,`,
    `  stdio: ["ignore", logFd, logFd],`,
    `  env: { ...process.env, NEXT_DEV_PORT: String(${args.port}), NEXT_TURBOPACK: "1" },`,
    `});`,
    `writeFileSync(${JSON.stringify(args.pidFilePath)}, String(child.pid));`,
    `child.unref();`,
    `closeSync(logFd);`,
    `process.exit(0);`,
    ``,
  ].join("\n");
}

/**
 * Task 11J STEP 1 — builds the PowerShell `-EncodedCommand` payload that
 * creates the dev-server process through WMI (`Win32_Process.Create` with
 * `Win32_ProcessStartup.ShowWindow = 0`): WmiPrvSE.exe parents the process
 * OUTSIDE the caller's Job Object with ZERO inherited CLI pipe handles and
 * ZERO console windows. The bootstrap rides base64 (`node -e "eval(…)"`),
 * so the command line never needs shell escaping. Exported so tests decode
 * and pin the script (ShowWindow=0, no cmd.exe, quoted node path).
 */
export function buildWin32WmiEncodedCommand(args: {
  readonly nodeExe: string;
  readonly bootstrap: string;
  readonly cwd: string;
}): string {
  const bootstrapBase64 = Buffer.from(args.bootstrap, "utf8").toString("base64");
  const commandLine = `"${args.nodeExe}" -e "eval(Buffer.from('${bootstrapBase64}','base64').toString('utf8'))"`;
  const psScript = [
    `$ErrorActionPreference = 'Stop'`,
    `$startup = New-Object System.Management.ManagementClass('Win32_ProcessStartup')`,
    `$startup.Properties['ShowWindow'].Value = 0`,
    `$process = New-Object System.Management.ManagementClass('Win32_Process')`,
    `$result = $process.Create('${commandLine.replaceAll("'", "''")}', '${args.cwd.replaceAll("'", "''")}', $startup)`,
    `[Console]::Out.Write($result.ReturnValue)`,
  ].join("\n");
  return Buffer.from(psScript, "utf16le").toString("base64");
}

/**
 * Starts the dev server DETACHED (Task 10H STEP 1 contract): incremental
 * dual-stack port selection → `next dev --turbopack` spawned fully
 * detached — POSIX keeps the direct spawn; Windows (Task 11J STEP 1)
 * parents the process through **WMI** (`Win32_Process.Create`,
 * `ShowWindow = 0`) so it lives OUTSIDE the caller's Job Object, inherits
 * ZERO CLI pipe handles, and allocates ZERO console windows, with the
 * direct spawn as the policy-restricted fallback → stdout/stderr appended
 * to `.orion/dev.log` → strict child-liveness monitoring throughout the
 * boot poll (`DEV_SERVER_EXITED` the moment the PID dies — a 200 from
 * ANOTHER app on the requested port is never trusted) → verified page
 * load (HTTP 200, no Next error markers, PID alive) → pid written as
 * `<pid>:<selectedPort>` → optional verified browser open → returns the
 * full step-by-step trace immediately. An already-running healthy server
 * is reported with `alreadyRunning: true` instead of spawning a duplicate.
 */
export async function startDetachedDevServer(
  options: {
    readonly projectRoot: string;
    readonly port?: number;
    readonly open?: boolean;
    readonly bootTimeoutMs?: number;
    /** Fail with `PORT_IN_USE` instead of advancing to the next free port. */
    readonly strictPort?: boolean;
  },
  deps: DetachedDevServerDeps = {},
): Promise<DetachedDevServerStart> {
  const projectRoot = options.projectRoot;
  const requestedPort = options.port ?? DEFAULT_DEV_PORT;
  const logPath = join(projectRoot, DEV_LOG_FILE);
  const probe = deps.probeImpl ?? probeHealthUrl;
  const trace: DevStartStep[] = [];

  // Local helper: fail with explicit failedStep + dev.log excerpt so
  // debugging is instantaneous (Task 10H STEP 1).
  const fail = (failedStep: string, message: string, code: OrionErrorCode): never => {
    throw new OrionError(message, {
      code,
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      details: { failedStep, logPath, logExcerpt: logTail(logPath), trace },
    });
  };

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
    const traceSteps: DevStartStep[] = [
      {
        step: "port_select",
        ok: true,
        port: recordedPort,
        requestedPort,
        skippedBusyPorts: [],
        ms: 0,
      },
      { step: "server_boot", ok: true, pid: recordedPid, logPath, ms: 0 },
      { step: "http_ready", ok: true, url: recordedUrl, status: 200, ms: 0 },
    ];
    const openStartedAt = Date.now();
    const open =
      options.open === true ? await openInBrowser(recordedUrl, deps) : { opened: false as const };
    traceSteps.push({
      step: "browser_open",
      ok: options.open !== true || open.opened,
      opened: open.opened,
      ...(open.opener === undefined ? {} : { opener: open.opener }),
      ...(open.error === undefined ? {} : { error: open.error }),
      ms: Date.now() - openStartedAt,
    });
    const verifyStartedAt = Date.now();
    const verify = await probe(recordedUrl);
    traceSteps.push({
      step: "app_verified",
      ok: verify.ok,
      url: recordedUrl,
      hasErrorOverlay: verify.hasNextErrorOverlay,
      ms: Date.now() - verifyStartedAt,
    });
    if (!verify.ok) {
      fail(
        "app_verified",
        `The already-running dev server answered but the page is unhealthy (${verify.status}${verify.hasNextErrorOverlay ? ", error overlay" : ""}).`,
        "DEV_START_FAILED",
      );
    }
    return {
      url: recordedUrl,
      pid: recordedPid,
      logPath,
      alreadyRunning: true,
      opened: open.opened,
      requestedPort,
      port: recordedPort,
      skippedBusyPorts: [],
      trace: traceSteps,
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

  // ── Step 1: dual-stack incremental port selection ─────────────────────
  const portStartedAt = Date.now();
  let scan: PortScanResult;
  try {
    scan = await resolveDevPort(requestedPort, options.strictPort === true, deps.fetchImpl);
  } catch (error) {
    trace.push({
      step: "port_select",
      ok: false,
      port: requestedPort,
      requestedPort,
      skippedBusyPorts: [],
      ms: Date.now() - portStartedAt,
    });
    throw error;
  }
  const port = scan.port;
  const url = `http://127.0.0.1:${port}`;
  trace.push({
    step: "port_select",
    ok: true,
    port,
    requestedPort,
    skippedBusyPorts: scan.skippedBusyPorts,
    ms: Date.now() - portStartedAt,
  });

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
  const bootStartedAt = Date.now();
  // Task 11J STEP 1 — cross-OS detached boot:
  // - POSIX: the verified direct detached spawn (process groups + detached
  //   are reliable; rounds 2–4 proved it).
  // - Windows (PRIMARY): WMI `Win32_Process.Create` through a hidden
  //   PowerShell — the bootstrap `node -e` process is parented by WmiPrvSE
  //   OUTSIDE the agent runner's Job Object, inherits ZERO CLI pipe
  //   handles (no 30 s pipe-EOF hangs), and `ShowWindow = 0` allocates
  //   ZERO console windows. The bootstrap opens the log itself, spawns the
  //   real dev server, and writes the REAL child PID for the poll below.
  //   (FALLBACK: direct detached spawn when PowerShell/WMI is restricted.)
  const bootPidFilePath = join(projectRoot, ".orion", "dev-boot-pid.txt");
  let detachedPid: number | undefined;
  if (process.platform === "win32") {
    const bootstrap = buildWin32DevBootstrapScript({
      projectRoot,
      nextBin,
      port,
      logPath,
      pidFilePath: bootPidFilePath,
    });
    const encoded = buildWin32WmiEncodedCommand({
      nodeExe: process.execPath,
      bootstrap,
      cwd: projectRoot,
    });
    rmSync(bootPidFilePath, { force: true });
    const powershell = spawnSync(
      join(
        process.env["SystemRoot"] ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { timeout: 5_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const wmiOk =
      powershell.error === undefined &&
      powershell.status === 0 &&
      (powershell.stdout?.toString("utf8").trim() ?? "") === "0";
    if (wmiOk) {
      // The bootstrap writes the REAL child PID fast — poll briefly.
      const pidPollStartedAt = Date.now();
      for (;;) {
        if (existsSync(bootPidFilePath)) {
          const pidText = readFileSync(bootPidFilePath, "utf8").trim();
          const pid = Number.parseInt(pidText, 10);
          if (Number.isFinite(pid) && pid > 0) {
            detachedPid = pid;
          }
          break;
        }
        if (Date.now() - pidPollStartedAt > 10_000) {
          break; // fall through to the liveness poll → DEV_SERVER_EXITED
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
  if (detachedPid === undefined) {
    // Direct detached spawn (POSIX always; Windows fallback when WMI is
    // restricted). The child owns its inherited log-fd duplicates — the
    // parent releases its copy immediately so no stray handle keeps a
    // pipe open (the bin.ts drain barrier flushes the JSON envelope).
    const logFd = openSync(logPath, "a");
    const child = spawnImpl(
      process.execPath,
      [nextBin, "dev", "--turbopack", "--port", String(port)],
      {
        cwd: projectRoot,
        shell: false,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", logFd, logFd],
        env: { ...process.env, NEXT_DEV_PORT: String(port), NEXT_TURBOPACK: "1" },
      },
    );
    detachedPid = child.pid;
    child.unref?.();
    closeSync(logFd);
  }

  // Exact `<pid>:<selectedPort>` record — the browser/wave URLs derive from
  // the SELECTED port, never the requested one (Task 10H STEP 1).
  writeFileSync(join(projectRoot, DEV_PID_FILE), `${detachedPid ?? -1}:${port}\n`, "utf8");
  trace.push({
    step: "server_boot",
    ok: detachedPid !== undefined,
    ...(detachedPid === undefined ? {} : { pid: detachedPid }),
    logPath,
    ms: Date.now() - bootStartedAt,
  });

  // ── Step 2: strict liveness + readiness poll ──────────────────────────
  const bootTimeoutMs = options.bootTimeoutMs ?? DEV_BOOT_TIMEOUT_MS;
  const startedAt = Date.now();
  for (;;) {
    if (detachedPid !== undefined && !isPidAlive(detachedPid)) {
      trace.push({
        step: "http_ready",
        ok: false,
        url,
        status: 0,
        ms: Date.now() - startedAt,
      });
      rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
      // CRITICAL INVARIANT (Task 10H STEP 1): the child exiting at ANY point
      // is an immediate typed failure with the dev.log tail — never let a
      // response from another app on this port read as our readiness.
      fail(
        "http_ready",
        "The detached dev server process exited during boot — never trust a 200 from another app (see .orion/dev.log).",
        "DEV_SERVER_EXITED",
      );
    }
    const health = await probe(url);
    if (health.ok) {
      trace.push({
        step: "http_ready",
        ok: true,
        url,
        status: health.status,
        ms: Date.now() - startedAt,
      });
      break;
    }
    if (Date.now() - startedAt > bootTimeoutMs) {
      trace.push({
        step: "http_ready",
        ok: false,
        url,
        status: health.status,
        ms: Date.now() - startedAt,
      });
      if (detachedPid !== undefined) {
        await killPidTree(detachedPid, deps);
      }
      rmSync(join(projectRoot, DEV_PID_FILE), { force: true });
      fail(
        "http_ready",
        `The detached dev server did not answer 200 on ${url} within ${Math.round(bootTimeoutMs / 1000)}s (see .orion/dev.log).`,
        "DEV_START_FAILED",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, BOOT_POLL_MS));
  }

  // ── Step 3: verified active-browser open (before the final page check —
  // the developer watches the browser paint WHILE the load is verified) ──
  const openStartedAt = Date.now();
  const open = options.open === true ? await openInBrowser(url, deps) : { opened: false as const };
  trace.push({
    step: "browser_open",
    ok: options.open !== true || open.opened,
    opened: open.opened,
    ...(open.opener === undefined ? {} : { opener: open.opener }),
    ...(open.error === undefined ? {} : { error: open.error }),
    ms: Date.now() - openStartedAt,
  });

  // ── Step 4: verified page load — child PID alive + clean HTML body ────
  const verifyStartedAt = Date.now();
  if (detachedPid === undefined || !isPidAlive(detachedPid)) {
    trace.push({
      step: "app_verified",
      ok: false,
      url,
      hasErrorOverlay: false,
      ms: Date.now() - verifyStartedAt,
    });
    fail(
      "app_verified",
      "The dev server answered 200 but its process died right after boot (see .orion/dev.log).",
      "DEV_SERVER_EXITED",
    );
  }
  const finalHealth = await probe(url);
  trace.push({
    step: "app_verified",
    ok: finalHealth.ok && !finalHealth.hasNextErrorOverlay,
    url,
    hasErrorOverlay: finalHealth.hasNextErrorOverlay,
    ms: Date.now() - verifyStartedAt,
  });
  if (!finalHealth.ok || finalHealth.hasNextErrorOverlay) {
    fail(
      "app_verified",
      `The dev server answered but the page is NOT a healthy app render (status ${finalHealth.status}${finalHealth.hasNextErrorOverlay ? ", Next error marker present" : ""}) — another app may be answering on port ${port} (see .orion/dev.log).`,
      "DEV_START_FAILED",
    );
  }

  return {
    url,
    pid: detachedPid,
    logPath,
    alreadyRunning: false,
    opened: open.opened,
    requestedPort,
    port,
    skippedBusyPorts: scan.skippedBusyPorts,
    trace,
  };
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
