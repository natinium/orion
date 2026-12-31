import { EXIT_CODES } from "./constants";

/** Stable machine-readable error codes surfaced by every Orion surface. */
export type OrionErrorCode =
  | "ABORTED"
  | "AUTH_FORBIDDEN"
  | "AUTH_INFRA_ERROR"
  | "AUTH_UNAUTHORIZED"
  | "BLUEPRINT_INVALID"
  | "BLUEPRINT_NOT_SUBMITTED"
  | "COMPATIBILITY_ERROR"
  | "CONFIG_INVALID"
  | "DECISION_MODEL_ERROR"
  | "DECISION_TOKEN_BUDGET"
  | "DECISION_UNSUPPORTED_BOX"
  | "EXTRACT_FAILED"
  | "EXTRACT_INCOMPLETE"
  | "EXTRACT_INVALID"
  | "SAFETY_GATE_INVALID_PROBABILITY"
  | "DEPENDENCY_SQUAT_BLOCKED"
  | "GOOGLE_CONTRACT_VIOLATION"
  | "INTERNAL_ERROR"
  | "MCP_AUDIENCE_REJECTED"
  | "MCP_LOCK_MISMATCH"
  | "MANIFEST_CORRUPT"
  | "MISSING_API_KEY"
  | "MISSING_REQUIRED_FLAGS"
  | "PATH_VIOLATION"
  // Task 11B STEP 2 — decision batcher failure surface.
  | "DUPLICATE_DECISION_KEY"
  // Task 11A STEP 1 — recipe engine failure surface.
  | "RECIPE_CAPABILITY_DENIED"
  | "RECIPE_NO_MATCHING_TARGET"
  | "RECIPE_VERIFY_FAILED"
  | "EXISTING_HOMEPAGE_PROTECTED"
  | "NO_ELIGIBLE_ACTION"
  | "HTN_CYCLE_DETECTED"
  | "PRECONDITION_UNSATISFIED"
  | "SURGICAL_SLOT_NOT_FOUND"
  | "RECIPE_CYCLE_DETECTED"
  // Task 10H STEP 1 — dev-server lifecycle failure surface.
  | "PORT_IN_USE"
  | "DEV_SERVER_EXITED"
  | "DEV_START_FAILED";

/** Process exit code understood by every Orion CLI command; mirrors {@link EXIT_CODES}. */
export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/** Stable JSON envelope produced by {@link OrionError.toJson}. */
export interface OrionErrorJson {
  readonly error: {
    readonly code: OrionErrorCode;
    readonly details: Record<string, unknown> | undefined;
    readonly fixCommand: string | undefined;
    readonly message: string;
  };
  readonly ok: false;
}

/** Construction options for {@link OrionError}. */
export interface OrionErrorOptions {
  /** Native ES error chaining (`Error.prototype.cause`). */
  readonly cause?: unknown;
  /** Machine-readable error code. */
  readonly code: OrionErrorCode;
  /** Structured context for logs and `--json` output. */
  readonly details?: Record<string, unknown>;
  /** Exit code override; defaults to {@link EXIT_CODES.RUNTIME_ERROR}. */
  readonly exitCode?: ExitCode;
  /** Copy-pasteable command that triages or fixes the error. */
  readonly fixCommand?: string;
}

/**
 * The single error type every Orion surface throws and serializes.
 * Infrastructure failures are represented explicitly — never silently
 * converted to `null`.
 */
export class OrionError extends Error {
  /** Machine-readable error code. */
  readonly code: OrionErrorCode;
  /** Exit code the CLI should exit with. */
  readonly exitCode: ExitCode;
  /** Copy-pasteable command that triages or fixes the error. */
  readonly fixCommand: string | undefined;
  /** Structured context for logs and `--json` output. */
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, options: OrionErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OrionError";
    this.code = options.code;
    this.exitCode = options.exitCode ?? EXIT_CODES.RUNTIME_ERROR;
    this.fixCommand = options.fixCommand;
    this.details = options.details;
  }

  /** Serializes to the stable JSON envelope used by `--json` output. */
  toJson(): OrionErrorJson {
    return {
      ok: false,
      error: {
        code: this.code,
        details: this.details,
        fixCommand: this.fixCommand,
        message: this.message,
      },
    };
  }
}

/**
 * Discriminated result union. Used by {@link AuthSessionContract} and every
 * CLI module so infrastructure errors are propagated — never converted to
 * `null`.
 */
export type Result<T, E = OrionError> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: E };

/** Wraps a successful value in a {@link Result}. */
export function ok<T>(data: T): Result<T, never> {
  return { ok: true, data };
}

/** Wraps a failure in a {@link Result}. */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
