import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { OrionErrorJson } from "@orionstack/core";

/**
 * Stream contract for every Orion CLI surface.
 *
 * Rules (tested, not aspirational):
 * 1. `stdout` carries ONLY explicitly requested data: `--json` envelopes,
 *    `cli search` / `schema` raw data dumps, and `--help` / `--version` text.
 * 2. `stderr` carries everything else: banners, summaries, spinners, prompts,
 *    warnings, and human-readable diagnostics.
 * 3. With `--json` set, `JSON.parse(stdout)` ALWAYS succeeds — success and
 *    failure envelopes both live on `stdout`; human logs stay on `stderr`.
 * 4. Without `--json`, failures still emit the machine-readable envelope on
 *    `stderr` when the caller is an external agent or non-interactive, so
 *    `2>&1 | jq` keeps working for automation that forgot `--json`.
 * 5. A successful `--json` command whose payload is `null`/`undefined`
 *    writes NOTHING to `stdout` (empty stream is `jq`-safe).
 */

/** Injectable IO abstraction (defaults to the real process streams). */
export interface CliIo {
  /** Environment map used for agent-context detection. */
  readonly env: Record<string, string | undefined>;
  /** Whether stdout is a terminal (interactive probe). */
  readonly isTTY: boolean;
  /** Human/JSON-error stream. */
  stderr(data: string): void;
  /** Data/JSON stream. */
  stdout(data: string): void;
}

/** Creates the real-process IO bound to stdout/stderr/process.env. */
export function createProcessIo(): CliIo {
  return {
    env: process.env,
    isTTY: process.stdout.isTTY === true,
    stderr: (data: string): void => {
      process.stderr.write(data);
    },
    stdout: (data: string): void => {
      process.stdout.write(data);
    },
  };
}

/** Success envelope written to `stdout` in `--json` mode. */
interface JsonOkEnvelope {
  readonly command: string;
  readonly data: Record<string, unknown>;
  /** False when the command itself failed (e.g. `build` not done) — NEVER
   * `true` alongside a non-zero exit code (Task 10D STEP 5 envelope rule). */
  readonly ok: boolean;
}

/** Every envelope `--json` mode can emit on `stdout`. */
type JsonEnvelope = JsonOkEnvelope | OrionErrorJson;

/** Serializes one JSON envelope + trailing newline. */
function renderEnvelope(envelope: JsonEnvelope): string {
  return `${JSON.stringify(envelope)}\n`;
}

/**
 * Writes the `--json` envelope. `null`/`undefined` payloads write nothing at
 * all — an empty stdout is the only unambiguous "no data" signal for
 * `jq -e` pipelines. `ok` defaults to `true`; callers whose command can
 * FAIL while still producing data (`orion build` not done) MUST pass
 * `ok: false` so the top-level envelope never reads `ok: true` with exit 1.
 */
export function writeJsonData(
  io: CliIo,
  command: string,
  data: Record<string, unknown> | null | undefined,
  options: { readonly ok?: boolean } = {},
): void {
  if (data === null || data === undefined) {
    return;
  }
  const envelope: JsonOkEnvelope = { command, data, ok: options.ok ?? true };
  io.stdout(renderEnvelope(envelope));
}

/** Writes the stable error envelope (`OrionError.toJson()` shape) verbatim. */
function writeJsonError(io: CliIo, error: OrionError): void {
  io.stderr("");
  io.stdout(renderEnvelope(error.toJson()));
}

/** Writes the machine envelope to stderr (agent / non-interactive, no --json). */
function writeMachineError(io: CliIo, error: OrionError): void {
  io.stderr(renderEnvelope(error.toJson()));
}

/** Wraps a non-Orion failure into the stable envelope shape. */
function toOrionError(error: unknown): OrionError {
  if (error instanceof OrionError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new OrionError(message, { cause: error, code: "INTERNAL_ERROR" });
}

/**
 * Emits a failure according to the stream contract and returns the exit
 * code the CLI should exit with.
 *
 * - `--json`: envelope on `stdout`, human line on `stderr`.
 * - external agent / non-interactive: envelope on `stderr`.
 * - interactive human: formatted human diagnostic on `stderr`.
 *
 * `CONFIG_INVALID` errors that carry the default runtime exit code are
 * remapped to `VALIDATION_OR_MISSING_FLAGS` (2) — every Orion validation
 * failure is a caller-fixable input problem.
 */
export function emitFailure(
  io: CliIo,
  options: { error: unknown; interactive: boolean; jsonRequested: boolean },
): number {
  const error = toOrionError(options.error);
  let exitCode = error.exitCode;
  if (error.code === "CONFIG_INVALID" && exitCode === EXIT_CODES.RUNTIME_ERROR) {
    exitCode = EXIT_CODES.VALIDATION_OR_MISSING_FLAGS;
  }

  if (options.jsonRequested) {
    writeJsonError(io, error);
    io.stderr(`✗ ${error.message}\n`);
    return exitCode;
  }
  if (!options.interactive) {
    writeMachineError(io, error);
    return exitCode;
  }
  io.stderr(formatOrionError(error));
  return exitCode;
}

/** One-line human diagnostic with optional fix hint. */
export function formatOrionError(error: unknown): string {
  const orionError = toOrionError(error);
  const lines = [`✗ ${orionError.message}`, `  code: ${orionError.code}`];
  if (orionError.fixCommand !== undefined) {
    lines.push(`  fix: ${orionError.fixCommand}`);
  }
  return `${lines.join("\n")}\n`;
}
