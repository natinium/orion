import { EXIT_CODES, OrionError } from "@orionstack/core";
import { startDevServer, type DevServerSupervisor } from "@orionstack/harness";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion dev [--port 3000]` — boots the `DevServerSupervisor` for the base
 * canvas in the working directory and streams dev-server logs to stderr.
 * SIGINT/SIGTERM tear the whole process tree down (no orphaned dev servers);
 * Ctrl-C exits 0.
 */

export interface DevCommandOptions {
  readonly json?: boolean;
  readonly port?: number;
}

export interface DevCommandDeps {
  /** Supervisor factory override (tests inject a fake). */
  readonly startServer?: typeof startDevServer;
  /** Signal-wait override (tests resolve it to drive shutdown). */
  readonly waitForSignal?: Promise<NodeJS.Signals>;
}

/**
 * Runs `orion dev`. Resolves only when the server is cleanly stopped; the
 * process stays alive until interrupted (or the child exits fatally).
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
