import { existsSync, readFileSync } from "node:fs";
import { isRunnerUnavailable as isRunnerUnavailableShared, runProjectTool } from "@orionstack/exec";
import { join } from "node:path";
import { EXIT_CODES } from "@orionstack/core";
import { auditDependencies } from "./dep-audit";
import { verifyMcpLockIntegrity } from "./mcp-integrity";
import { scanProject } from "./static/ast-scanner";
import { runStaticSecurityRules } from "./static/rules";
import {
  SECURITY_EXIT_CODE,
  TOOLCHAIN_EXIT_CODE,
  type CheckStageResult,
  type OrionCheckReport,
  type SecurityFinding,
} from "./types";

/**
 * `runOrionCheck()` — the orchestrator behind `orion check`.
 *
 * Stage order: static-security → dep-audit → mcp-lock → oxlint → oxfmt →
 * tsc → vitest → (optional) playwright. Security stages always run and use
 * fail-fast aggregation: any `error` finding skips the heavyweight toolchain
 * stages (they cannot be trusted on an insecure tree) and forces exit 4.
 * Tool executions are injectable so unit tests never spawn processes.
 */

/** One project toolchain command descriptor (resolved via @orionstack/exec). */
export interface CheckCommand {
  readonly pkg: string;
  readonly bin: string;
  readonly args: readonly string[];
}

/** Injectable process runner for deterministic tests. */
export type CheckExec = (command: CheckCommand & { readonly cwd: string }) => {
  readonly status: number;
  readonly stderr: string;
  readonly stdout: string;
};

/**
 * Default runner: resolves the tool's real JS bin from the project's own
 * `node_modules` via `@orionstack/exec` (`process.execPath`, `shell: false`)
 * — the Task 10D STEP 2 fix for Windows `.cmd` shim resolution failures and
 * Node 24 `[DEP0190]` warnings. No `pnpm exec` indirection, no shell.
 */
const defaultExec: CheckExec = ({ args, bin, cwd, pkg }) => runProjectTool(cwd, pkg, bin, args);

/** Detects "tool runner unreachable" — shared with the exec package. */
function isRunnerUnavailable(status: number, output: string): boolean {
  return isRunnerUnavailableShared(status, output);
}

export interface OrionCheckOptions {
  readonly projectRoot: string;
  readonly skipLint?: boolean;
  readonly skipTypecheck?: boolean;
  readonly skipTests?: boolean;
  /** Runs the optional playwright stage (default off). */
  readonly e2e?: boolean;
  /** Injectable exec (defaults to spawnSync). */
  readonly exec?: CheckExec;
}

/** Runs one toolchain command into a CheckStageResult. */
function runToolStage(
  id: string,
  label: string,
  command: CheckCommand,
  projectRoot: string,
  exec: CheckExec,
): CheckStageResult {
  const result = exec({ args: command.args, bin: command.bin, cwd: projectRoot, pkg: command.pkg });
  const combined = `${result.stdout}\n${result.stderr}`;
  const tail = combined.trim().split("\n").slice(-12).join("\n");
  if (result.status === 0) {
    return { id, output: undefined, status: "pass", summary: `${label} passed.` };
  }
  if (isRunnerUnavailable(result.status, combined)) {
    return {
      id,
      output: tail.slice(0, 2000),
      status: "warn",
      summary: `${label} runner unavailable in this directory — treated as warning, not a violation.`,
    };
  }
  return {
    id,
    output: tail.slice(0, 4000),
    status: "fail",
    summary: `${label} failed (exit ${result.status}).`,
  };
}

/** True when the stage list contains a failed stage (warn does not fail). */
function hasFailure(stages: readonly CheckStageResult[]): boolean {
  return stages.some((stage) => stage.status === "fail");
}

/**
 * Runs the full Orion check pipeline and returns the report + exit code.
 */
export async function runOrionCheck(options: OrionCheckOptions): Promise<OrionCheckReport> {
  const { projectRoot, exec = defaultExec } = options;
  const stages: CheckStageResult[] = [];

  // ── Stage 1: static security rules ──────────────────────────────────
  const scan = scanProject(projectRoot);
  const staticFindings: SecurityFinding[] = runStaticSecurityRules(scan);
  const staticErrors = staticFindings.filter((f) => f.severity === "error");
  stages.push({
    findings: staticFindings,
    id: "static-security",
    status: staticErrors.length > 0 ? "fail" : staticFindings.length > 0 ? "warn" : "pass",
    summary:
      staticErrors.length > 0
        ? `${staticErrors.length} static security violation(s).`
        : staticFindings.length > 0
          ? `${staticFindings.length} warning(s).`
          : "no static security violations.",
  });

  // ── Stage 2: dependency audit ───────────────────────────────────────
  const packageJsonPath = join(projectRoot, "package.json");
  const depFindings: SecurityFinding[] = [];
  if (existsSync(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Parameters<
        typeof auditDependencies
      >[0];
      depFindings.push(...auditDependencies(packageJson));
    } catch {
      depFindings.push({
        file: "package.json",
        fixHint: "Restore valid JSON in package.json.",
        line: 0,
        message: "package.json is not valid JSON.",
        ruleId: "orion/dependency-audit-unreadable",
        severity: "error",
      });
    }
  }
  const depErrors = depFindings.filter((f) => f.severity === "error");
  stages.push({
    findings: depFindings,
    id: "dep-audit",
    status: depErrors.length > 0 ? "fail" : depFindings.length > 0 ? "warn" : "pass",
    summary:
      depErrors.length > 0
        ? `${depErrors.length} dependency violation(s).`
        : depFindings.length > 0
          ? `${depFindings.length} dependency warning(s).`
          : "dependencies clean.",
  });

  // ── Stage 3: MCP lockfile integrity (only when a lockfile exists) ────
  let mcpFindings: SecurityFinding[] = [];
  let mcpFailed = false;
  const lockPath = join(projectRoot, ".orion", "mcp-lock.json");
  if (!existsSync(lockPath)) {
    stages.push({
      findings: [],
      id: "mcp-lock",
      status: "pass",
      summary: "no .orion/mcp-lock.json present (v3 UI-only apps ship none).",
    });
  } else {
    try {
      const integrity = await verifyMcpLockIntegrity(projectRoot);
      mcpFindings = [...integrity.findings];
      stages.push({
        findings: mcpFindings,
        id: "mcp-lock",
        status: mcpFindings.some((f) => f.severity === "error") ? "fail" : "pass",
        summary:
          mcpFindings.length === 0
            ? integrity.toolCount > 0
              ? `lockfile verified (${integrity.toolCount} pinned tool(s)).`
              : "lockfile present but empty."
            : "lockfile integrity violated.",
      });
    } catch (error) {
      mcpFailed = true;
      stages.push({
        findings: [],
        id: "mcp-lock",
        output: error instanceof Error ? error.message.slice(0, 2000) : undefined,
        status: "fail",
        summary: "MCP lockfile verification failed.",
      });
    }
  }
  const mcpErrors = mcpFindings.filter((f) => f.severity === "error");

  const securityFailed =
    staticErrors.length > 0 || depErrors.length > 0 || mcpErrors.length > 0 || mcpFailed;
  if (securityFailed) {
    // Fail fast: heavyweight stages cannot be trusted on an insecure tree.
    const skipReason = "skipped — security violations must be fixed first.";
    if (!options.skipLint) {
      stages.push({ id: "lint", status: "skipped", summary: skipReason });
    }
    if (!options.skipTypecheck) {
      stages.push({ id: "typecheck", status: "skipped", summary: skipReason });
    }
    if (!options.skipTests) {
      stages.push({ id: "tests", status: "skipped", summary: skipReason });
    }
    if (options.e2e) {
      stages.push({ id: "e2e", status: "skipped", summary: skipReason });
    }
    return {
      exitCode: SECURITY_EXIT_CODE,
      ok: false,
      projectRoot,
      stages,
    };
  }

  // ── Stage 4+: toolchain stages (injectable, skippable) ──────────────
  if (!options.skipLint) {
    stages.push(
      runToolStage(
        "lint",
        "oxlint",
        { args: ["."], bin: "oxlint", pkg: "oxlint" },
        projectRoot,
        exec,
      ),
    );
    stages.push(
      runToolStage(
        "format",
        "oxfmt --check",
        { args: ["--check", "."], bin: "oxfmt", pkg: "oxfmt" },
        projectRoot,
        exec,
      ),
    );
  }
  if (!options.skipTypecheck) {
    stages.push(
      runToolStage(
        "typecheck",
        "tsc --noEmit",
        { args: ["--noEmit"], bin: "tsc", pkg: "typescript" },
        projectRoot,
        exec,
      ),
    );
  }
  if (!options.skipTests) {
    stages.push(
      runToolStage(
        "tests",
        "vitest run",
        // --passWithNoTests: projects without a test suite pass the gate
        // instead of failing on an empty include glob.
        { args: ["run", "--passWithNoTests"], bin: "vitest", pkg: "vitest" },
        projectRoot,
        exec,
      ),
    );
  }
  if (options.e2e) {
    stages.push(
      runToolStage(
        "e2e",
        "playwright test",
        { args: ["test"], bin: "playwright", pkg: "@playwright/test" },
        projectRoot,
        exec,
      ),
    );
  }

  const toolchainFailed = hasFailure(stages);
  return {
    exitCode: toolchainFailed ? TOOLCHAIN_EXIT_CODE : EXIT_CODES.OK,
    ok: !toolchainFailed,
    projectRoot,
    stages,
  };
}
