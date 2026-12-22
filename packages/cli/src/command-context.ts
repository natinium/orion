import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { AgentContextInfo } from "@orionstack/core";
import type { CliIo } from "./io";

/**
 * Everything a command implementation needs, resolved once in `runCli` and
 * passed down. Commands stay pure-ish (explicit cwd, explicit IO, explicit
 * prompt surface) so both the binary and the test suite drive them
 * identically.
 */

/** Resolved per-invocation environment for a command run. */
export interface CommandContext {
  /** Agent/CI/TTY classification for this invocation. */
  readonly ctx: AgentContextInfo;
  /** Working directory the command operates on (defaults to process.cwd()). */
  readonly cwd: string;
  /** Stream contract. */
  readonly io: CliIo;
  /** Interactive prompt surface (lazily materialized, clack-backed). */
  prompts: InteractivePromptsHolder;
}

/** Lazy prompt holder — clack only loads when a TTY flow asks for it. */
interface InteractivePromptsHolder {
  get(): Promise<import("./prompts").InteractivePrompts>;
}

/** Command run mode flags shared by every guarded compiler surface. */
export interface GuardrailFlags {
  readonly diff?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly overwrite?: boolean;
}

/** True when the caller asked for machine-readable stdout. */
export function isJsonRequested(flags: { readonly json?: boolean }): boolean {
  return flags.json === true;
}

/** Builds `MISSING_REQUIRED_FLAGS` errors with a copy-pasteable fix. */
export function missingFlags(
  message: string,
  details: Record<string, unknown> = {},
  fixCommand?: string,
): OrionError {
  return new OrionError(message, {
    code: "MISSING_REQUIRED_FLAGS",
    details,
    exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    ...(fixCommand === undefined ? {} : { fixCommand }),
  });
}
