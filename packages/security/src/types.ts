/**
 * Shared contract for Orion's security surface: static-rule findings, per
 * stage results, and the unified `orion check` report.
 */

/** Severity of a static-security finding. */
export type SecuritySeverity = "error" | "warn";

/** One security finding with an actionable fix hint. */
export interface SecurityFinding {
  /** Stable machine id, e.g. `orion/no-proxy-authz`. */
  readonly ruleId: string;
  readonly severity: SecuritySeverity;
  /** Project-relative POSIX path of the offending file. */
  readonly file: string;
  /** 1-based line number (0 = file-level). */
  readonly line: number;
  readonly message: string;
  readonly fixHint: string;
}

/** Outcome of one `orion check` stage. */
export interface CheckStageResult {
  /** Stable stage id: `static-security`, `dep-audit`, `mcp-lock`, `lint`, `format`, `typecheck`, `tests`, `e2e`. */
  readonly id: string;
  readonly status: "fail" | "pass" | "skipped" | "warn";
  /** Static/audit findings for security stages. */
  readonly findings?: readonly SecurityFinding[];
  /** Human-readable stage summary. */
  readonly summary: string;
  /** Truncated tool output for failed stages (lint/typecheck/tests). */
  readonly output?: string;
}

/** Full `orion check` report (the `--json` payload shape). */
export interface OrionCheckReport {
  /** True when every requested stage passed. */
  readonly ok: boolean;
  /** Process exit code the CLI should use: 0 | 1 | 4. */
  readonly exitCode: number;
  readonly projectRoot: string;
  readonly stages: readonly CheckStageResult[];
}

/** Error/dep/mcp-lock findings fail the run with `SECURITY_VIOLATION`. */
export const SECURITY_EXIT_CODE = 4;

/** Lint/typecheck/test failures exit with the runtime-error code. */
export const TOOLCHAIN_EXIT_CODE = 1;
