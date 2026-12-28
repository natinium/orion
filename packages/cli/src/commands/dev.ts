import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  devServerStatus,
  startDetachedDevServer,
  startDevServer,
  stopDetachedDevServer,
  type DevServerSupervisor,
  type DevStartStep,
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
  /** Task 10H STEP 1: refuse to advance to the next free port. */
  readonly strictPort?: boolean;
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

/** One human `orion dev start` trace line (stderr only, Task 10H STEP 1). */
function describeTraceStep(entry: DevStartStep): string {
  const mark = entry.ok ? "✓" : "✗";
  switch (entry.step) {
    case "port_select":
      return `${mark} port ${entry.port}${entry.skippedBusyPorts.length > 0 ? ` (skipped busy: ${entry.skippedBusyPorts.join(", ")})` : ""} · ${entry.ms}ms`;
    case "server_boot":
      return `${mark} server boot pid ${entry.pid ?? "?"} · log: ${entry.logPath} · ${entry.ms}ms`;
    case "http_ready":
      return `${mark} HTTP ready ${entry.url} (status ${entry.status}) · ${entry.ms}ms`;
    case "browser_open":
      return entry.opened
        ? `${mark} browser opened via ${entry.opener ?? "OS default"} · ${entry.ms}ms`
        : `${mark === "✓" ? "-" : "✗"} browser not opened${entry.error === undefined ? " (not requested)" : ` — ${entry.error}`} · ${entry.ms}ms`;
    case "app_verified":
      return `${mark} app verified ${entry.url} (error overlay: ${entry.hasErrorOverlay ? "YES" : "no"}) · ${entry.ms}ms`;
  }
}

/**
 * Runs `orion dev start` — incremental-port detached boot + strict child
 * liveness + verified page load + optional verified browser open (Task 10H
 * STEP 1), then IMMEDIATE exit 0. Every launch step is traced on stderr;
 * the `--json` envelope carries the full structured trace. Any step failure
 * exits 1 with the failed step + a `.orion/dev.log` excerpt.
 */
export async function runDevStart(
  options: DevStartCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  let start;
  try {
    start = await startDetachedDevServer({
      projectRoot: command.cwd,
      ...(options.port === undefined ? {} : { port: options.port }),
      open: options.open === true,
      strictPort: options.strictPort === true,
    });
  } catch (error) {
    // --json keeps the pure-stdout contract: the error rethrows so the
    // top-level handler writes the structured error envelope (with the
    // failedStep + dev.log excerpt inside error.details) — Task 10E STEP 4a.
    if (error instanceof OrionError && !isJsonRequested(options)) {
      const details = (error.details ?? {}) as {
        failedStep?: string;
        logExcerpt?: string;
      };
      io.stderr(
        `✗ dev start failed${details.failedStep === undefined ? "" : ` at step "${details.failedStep}"`}: ${error.message}\n`,
      );
      if (details.logExcerpt !== undefined && details.logExcerpt !== "") {
        io.stderr(
          `  .orion/dev.log tail:\n${details.logExcerpt
            .split("\n")
            .map((line) => `  | ${line}`)
            .join("\n")}\n`,
        );
      }
      if (error.fixCommand !== undefined) {
        io.stderr(`  fix: ${error.fixCommand}\n`);
      }
      return error.exitCode;
    }
    throw error;
  }
  for (const entry of start.trace) {
    io.stderr(`◆ ${describeTraceStep(entry)}\n`);
  }
  if (isJsonRequested(options)) {
    writeJsonData(io, "dev start", {
      alreadyRunning: start.alreadyRunning,
      logPath: start.logPath,
      ok: true,
      opened: start.opened,
      pid: start.pid ?? null,
      port: start.port,
      requestedPort: start.requestedPort,
      skippedBusyPorts: start.skippedBusyPorts,
      trace: start.trace,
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
