import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  devServerStatus,
  startDetachedDevServer,
  startDevServer,
  stopDetachedDevServer,
  type DevServerSupervisor,
} from "@orionstack/harness";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion dev` — the dev-server lifecycle surface.
 *
 * - `orion dev [--port 3000]` — FOREGROUND supervisor (unchanged): streams
 *   dev-server logs to stderr; SIGINT/SIGTERM tear the whole process tree
 *   down (no orphaned dev servers); Ctrl-C exits 0.
 * - `orion dev start [--port] [--open] [--json]` — DETACHED boot (Task 10E
 *   STEP 5): pid file + log file, poll-until-200, optional default-browser
 *   open (CI-safe), returns immediately so coding agents never hang.
 * - `orion dev stop [--json]` — kills the detached process tree cleanly.
 * - `orion dev status [--json]` — pid + health probe.
 */

export interface DevCommandOptions {
  readonly json?: boolean;
  readonly port?: number;
}

/** Options for `orion dev start`. */
export interface DevStartCommandOptions extends DevCommandOptions {
  readonly open?: boolean;
}

export interface DevCommandDeps {
  /** Supervisor factory override (tests inject a fake). */
  readonly startServer?: typeof startDevServer;
  /** Signal-wait override (tests resolve it to drive shutdown). */
  readonly waitForSignal?: Promise<NodeJS.Signals>;
}

/**
 * Runs `orion dev` (foreground). Resolves only when the server is cleanly
 * stopped; the process stays alive until interrupted (or the child exits
 * fatally).
 */
export async function runDev(
  options: DevCommandOptions,
  command: CommandContext,
  deps: DevCommandDeps = {},
): Promise<number> {
  const { io } = command;
  const startServer = deps.startServer ?? startDevServer;

  let supervisor: DevServerSupervisor;
  try {
    supervisor = await startServer({
      projectRoot: command.cwd,
      ...(options.port === undefined ? {} : { port: options.port }),
      onLog: (line) => io.stderr(`${line}\n`),
    });
  } catch (error) {
    if (error instanceof OrionError) {
      throw error;
    }
    throw new OrionError(
      `Failed to start the dev server: ${error instanceof Error ? error.message : String(error)}`,
      { code: "INTERNAL_ERROR", exitCode: EXIT_CODES.RUNTIME_ERROR, fixCommand: "pnpm dev" },
    );
  }

  let exitCode = EXIT_CODES.OK;
  const shutdown = (signal: NodeJS.Signals): void => {
    exitCode = EXIT_CODES.OK;
    void supervisor
      .stop()
      .catch(() => undefined)
      .finally(() => {
        io.stderr(`\n◆ dev server stopped (${signal}).\n`);
      });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  if (isJsonRequested(options)) {
    writeJsonData(io, "dev", { ok: true, port: supervisor.port, url: supervisor.url });
  } else {
    io.stderr(`◆ dev server live at ${supervisor.url} — Ctrl-C to stop.\n`);
  }

  // Stay alive until SIGINT/SIGTERM (production) or the injected signal
  // promise resolves (tests drive shutdown deterministically).
  const signal = deps.waitForSignal ?? new Promise<NodeJS.Signals>(() => {});
  await signal;
  await supervisor.stop();
  return exitCode;
}

/**
 * Runs `orion dev start` — detached boot + health poll + optional browser
 * open, then IMMEDIATE exit 0 (stdout envelope carries url/pid/logPath).
 */
export async function runDevStart(
  options: DevStartCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const start = await startDetachedDevServer({
    projectRoot: command.cwd,
    ...(options.port === undefined ? {} : { port: options.port }),
    open: options.open === true,
  });
  if (isJsonRequested(options)) {
    writeJsonData(io, "dev start", {
      alreadyRunning: start.alreadyRunning,
      logPath: start.logPath,
      ok: true,
      opened: start.opened,
      pid: start.pid ?? null,
      url: start.url,
    });
  } else {
    io.stderr(
      start.alreadyRunning
        ? `◆ dev server already running at ${start.url} (pid ${start.pid ?? "?"}) — log: ${start.logPath}\n`
        : `◆ dev server live at ${start.url} (pid ${start.pid ?? "?"}) — log: ${start.logPath}\n`,
    );
    if (start.opened) {
      io.stderr(`◆ opened ${start.url} in the default browser — HMR paints every orion build.\n`);
    }
  }
  return EXIT_CODES.OK;
}

/** Runs `orion dev stop` — kills the detached tree and removes the pid file. */
export async function runDevStop(
  options: DevCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const stop = await stopDetachedDevServer(command.cwd);
  if (isJsonRequested(options)) {
    writeJsonData(io, "dev stop", {
      ok: true,
      pid: stop.pid ?? null,
      stopped: stop.stopped,
    });
  } else {
    io.stderr(
      stop.stopped
        ? `◆ dev server stopped (pid ${stop.pid ?? "?"}).\n`
        : "◆ no detached dev server recorded — nothing to stop.\n",
    );
  }
  return EXIT_CODES.OK;
}

/** Runs `orion dev status` — pid-file liveness + HTTP health probe. */
export async function runDevStatus(
  options: DevCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const status = await devServerStatus(command.cwd);
  if (isJsonRequested(options)) {
    writeJsonData(io, "dev status", {
      healthy: status.healthy ?? null,
      ok: true,
      pid: status.pid ?? null,
      running: status.running,
      url: status.url ?? null,
    });
  } else {
    io.stderr(
      status.running
        ? `◆ dev server ${status.healthy ? "healthy" : "NOT responding"} at ${status.url} (pid ${status.pid ?? "?"}).\n`
        : "◆ no detached dev server running.\n",
    );
  }
  return EXIT_CODES.OK;
}
