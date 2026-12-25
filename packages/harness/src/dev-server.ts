import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { resolveProjectBinJs } from "@orionstack/exec";

/**
 * `DevServerSupervisor` (Task 10B STEP 5) — boots `next dev --turbopack`
 * under a cleanly-owned process tree so `orion dev` and
 * `orion build --watch` stream every Decision Loop iteration live via HMR
 * while never leaving an orphaned dev server behind.
 *
 * - POSIX: the child spawns in its own process GROUP (`detached: true`) and
 *   termination kills `-pid` (the whole tree).
 * - Windows: termination runs `taskkill /pid <pid> /t /f`.
 * - `probeHealth(route)` checks HTTP 200 AND the absence of Next's
 *   `__next_error__` / `NEXT_HTTP_ERROR_FALLBACK` error markers, so a
 *   pretty-but-broken page never counts as healthy.
 */

/** Default dev-server port. */
export const DEFAULT_DEV_PORT = 3000;

/** Health-probe timeout for the initial boot poll (ms). */
export const DEV_BOOT_TIMEOUT_MS = 120_000;

/** Poll interval while waiting for the server to come up (ms). */
const BOOT_POLL_MS = 500;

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
