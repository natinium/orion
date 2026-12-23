import { EXIT_CODES } from "@orionstack/core";
import { runOrionCheck } from "@orionstack/security";
import type { OrionCheckReport } from "@orionstack/security";
import { resolve } from "node:path";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion check` — the unified quality gate: static security rules, dep
 * audit, MCP lock integrity, then oxlint/oxfmt/tsc/vitest (playwright with
 * --e2e). Stream contract: report envelope on stdout with --json, human
 * stage diagnostics on stderr.
 */

export interface CheckCommandOptions {
  readonly e2e?: boolean;
  readonly json?: boolean;
  readonly quiet?: boolean;
  readonly skipLint?: boolean;
  readonly skipTests?: boolean;
  readonly skipTypecheck?: boolean;
}

/** Human-readable stage summary lines (stderr). */
function formatReport(report: OrionCheckReport): string {
  const lines: string[] = [];
  for (const stage of report.stages) {
    const icon =
      stage.status === "pass"
        ? "✓"
        : stage.status === "fail"
          ? "✗"
          : stage.status === "warn"
            ? "!"
            : "-";
    lines.push(`  ${icon} ${stage.id}: ${stage.summary}`);
    for (const finding of stage.findings ?? []) {
      lines.push(`      ${finding.file}:${finding.line} [${finding.ruleId}] ${finding.message}`);
      lines.push(`        fix: ${finding.fixHint}`);
    }
    if (stage.output !== undefined) {
      lines.push(`      ${stage.output.split("\n").slice(-4).join("\n      ")}`);
    }
  }
  return lines.join("\n");
}

/**
 * Runs `orion check [path]`. Returns the process exit code (0 | 1 | 4).
 */
export async function runCheck(
  projectRootArg: string | undefined,
  options: CheckCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const projectRoot = resolve(command.cwd, projectRootArg ?? ".");

  const report = await runOrionCheck({
    e2e: options.e2e,
    projectRoot,
    skipLint: options.skipLint,
    skipTests: options.skipTests,
    skipTypecheck: options.skipTypecheck,
  });

  const reportData = {
    exitCode: report.exitCode,
    ok: report.ok,
    projectRoot: report.projectRoot,
    stages: report.stages.map((stage) => ({
      findings: stage.findings,
      id: stage.id,
      output: stage.output,
      status: stage.status,
      summary: stage.summary,
    })),
  };

  if (report.ok) {
    if (isJsonRequested(options)) {
      writeJsonData(io, "check", reportData);
    }
    if (options.quiet !== true) {
      io.stderr(`✔ orion check passed — ${report.stages.length} stage(s) evaluated.\n`);
      io.stderr(`${formatReport(report)}\n`);
    }
    return EXIT_CODES.OK;
  }

  if (options.quiet !== true) {
    io.stderr(`${formatReport(report)}\n`);
  }

  if (isJsonRequested(options)) {
    // Failure envelope on stdout — JSON.parse(stdout) stays safe end-to-end.
    const envelope = {
      error: {
        code:
          report.exitCode === EXIT_CODES.SECURITY_VIOLATION ? "SECURITY_VIOLATION" : "CHECK_FAILED",
        details: { report: reportData },
        fixCommand:
          report.exitCode === EXIT_CODES.SECURITY_VIOLATION
            ? "Fix the findings above, then re-run `orion check --json`."
            : "Fix the failed toolchain stages, then re-run `orion check --json`.",
        message: "orion check reported failures.",
      },
      ok: false as const,
    };
    io.stdout(`${JSON.stringify(envelope)}\n`);
  }
  io.stderr(
    `✗ orion check failed — exit code ${report.exitCode} (${report.exitCode === EXIT_CODES.SECURITY_VIOLATION ? "security violation" : "toolchain failure"}).\n`,
  );
  return report.exitCode;
}
