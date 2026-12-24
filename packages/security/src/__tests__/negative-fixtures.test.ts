import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyMcpLockIntegrity } from "../mcp-integrity";
import { runOrionCheck } from "../check-runner";
import { runStaticSecurityRules, scanProject } from "../index";
import { SECURITY_EXIT_CODE } from "../types";
import type { SecurityFinding } from "../types";

/**
 * Negative-fixture verification: every intentionally vulnerable scenario
 * under `fixtures/security-negative-app/scenarios/<name>` is materialized
 * into a temp dir and must FAIL with the exact expected ruleIds. In-repo
 * scenario sources stay inert (placeholders instead of real token shapes;
 * excluded from root lint); secret tails are assembled only at runtime.
 */

const SCENARIOS = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "fixtures",
  "security-negative-app",
  "scenarios",
);

/** Stripe-shaped tail assembled at runtime (never committed contiguously). */
const STRIPE_TAIL = "51H8xYzAbCdEfGhIjKlMnOpQr";

function materialize(scenario: string): string {
  const target = mkdtempSync(join(tmpdir(), `orion-neg-${scenario}-`));
  cpSync(join(SCENARIOS, scenario), target, { recursive: true });
  return target;
}

function ruleIds(projectRoot: string): string[] {
  const findings: SecurityFinding[] = runStaticSecurityRules(scanProject(projectRoot));
  return [...new Set(findings.map((finding) => finding.ruleId))];
}

describe("negative fixtures — every vulnerability class is caught", () => {
  it("proxy-authz: proxy importing auth/session machinery", () => {
    const projectRoot = materialize("proxy-authz");
    expect(ruleIds(projectRoot)).toContain("orion/no-proxy-authz");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("db-outside-dal: page importing db + drizzle directly", () => {
    const projectRoot = materialize("db-outside-dal");
    expect(ruleIds(projectRoot)).toContain("orion/no-db-outside-dal");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("raw-mcp: raw McpServer outside the locked pipeline", () => {
    const projectRoot = materialize("raw-mcp");
    expect(ruleIds(projectRoot)).toContain("orion/no-raw-mcp-registration");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("distdir-override: next.config distDir override", () => {
    const projectRoot = materialize("distdir-override");
    expect(ruleIds(projectRoot)).toContain("orion/no-distdir-or-server-secrets");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("server-secrets: hardcoded credentials inside 'use server' code", () => {
    const projectRoot = materialize("server-secrets");
    // Assemble the runtime secret tails (repo sources hold placeholders so
    // GitHub push protection never sees a contiguous token shape).
    writeFileSync(
      join(projectRoot, "src", "features", "ledgers", "actions.ts"),
      readFileSync(
        join(SCENARIOS, "server-secrets", "src", "features", "ledgers", "actions.ts"),
        "utf8",
      )
        .replace("@STRIPE_TAIL@", STRIPE_TAIL)
        .replace("@TAIL@", "0123456789abcdefghijklmnopqrstuvwxyzABCDEF"),
      "utf8",
    );
    expect(ruleIds(projectRoot)).toContain("orion/no-distdir-or-server-secrets");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("cookie-in-use-cache: cookies() inside a use cache scope", () => {
    const projectRoot = materialize("cookie-in-use-cache");
    expect(ruleIds(projectRoot)).toContain("orion/no-cookie-in-use-cache");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("auth-passthrough: inbound bearer relayed into outbound fetch", () => {
    const projectRoot = materialize("auth-passthrough");
    expect(ruleIds(projectRoot)).toContain("orion/no-auth-header-passthrough");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("unbounded-retry: while(true) fetch without bounds", () => {
    const projectRoot = materialize("unbounded-retry");
    expect(ruleIds(projectRoot)).toContain("orion/no-unbounded-retry");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("squat-dependency: blocklist packages + unsafe floors fail dep-audit", async () => {
    const projectRoot = materialize("squat-dependency");
    const report = await runOrionCheck({
      exec: () => ({ status: 0, stderr: "", stdout: "" }),
      projectRoot,
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.exitCode).toBe(SECURITY_EXIT_CODE);
    const depStage = report.stages.find((stage) => stage.id === "dep-audit");
    const ids = (depStage?.findings ?? []).map((finding) => finding.ruleId);
    expect(ids).toContain("orion/no-squat-dependency");
    expect(ids).toContain("orion/unsafe-dependency-floor");
    expect(report.stages.find((stage) => stage.id === "lint")?.status).toBe("skipped");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("tampered-mcp-lock: malformed digest entries fail the gate (exit 4)", async () => {
    const projectRoot = materialize("tampered-mcp-lock");
    // v3 verifies lockfile SHAPE: the tampered fixture's non-hex digest is
    // flagged instead of re-extracting live descriptors.
    const integrity = await verifyMcpLockIntegrity(projectRoot);
    expect(integrity.findings.map((f) => f.ruleId)).toContain("orion/mcp-lock-malformed");
    const report = await runOrionCheck({
      exec: () => ({ status: 0, stderr: "", stdout: "" }),
      projectRoot,
      skipTests: true,
      skipTypecheck: true,
      skipLint: true,
    });
    expect(report.ok).toBe(false);
    expect(report.exitCode).toBe(SECURITY_EXIT_CODE);
    rmSync(projectRoot, { force: true, recursive: true });
  });
});
