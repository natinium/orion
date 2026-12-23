import { describe, expect, it } from "vitest";
import { runOrionCheck } from "../check-runner";
import { SECURITY_EXIT_CODE, TOOLCHAIN_EXIT_CODE } from "../types";
import type { CheckExec } from "../check-runner";

/**
 * check-runner orchestration: stage order, fail-fast security semantics,
 * toolchain aggregation, and exit-code mapping — all with an injected exec
 * (unit tests never spawn real processes).
 */

const ALL_OK: CheckExec = () => ({ status: 0, stderr: "", stdout: "" });

function execFailingFor(prefix: string, status: number): CheckExec {
  return ({ cmd, args }) => {
    const commandLine = `${cmd} ${args.join(" ")}`;
    if (commandLine.includes(prefix)) {
      return { status, stderr: `simulated ${prefix} failure`, stdout: "" };
    }
    return { status: 0, stderr: "", stdout: "" };
  };
}

describe("runOrionCheck", () => {
  it("passes all stages on a clean empty project and exits 0", async () => {
    const report = await runOrionCheck({
      exec: ALL_OK,
      projectRoot: "/tmp/orion-check-clean-fixture",
    });
    expect(report.ok).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.stages.map((stage) => stage.id)).toEqual([
      "static-security",
      "dep-audit",
      "mcp-lock",
      "lint",
      "format",
      "typecheck",
      "tests",
    ]);
    expect(report.stages.every((stage) => stage.status === "pass")).toBe(true);
  });

  it("runs the e2e stage only when requested", async () => {
    const report = await runOrionCheck({
      e2e: true,
      exec: ALL_OK,
      projectRoot: "/tmp/orion-check-clean-fixture",
      skipTests: true,
      skipTypecheck: true,
      skipLint: true,
    });
    expect(report.stages.map((stage) => stage.id)).toEqual([
      "static-security",
      "dep-audit",
      "mcp-lock",
      "e2e",
    ]);
  });

  it("skips requested stages", async () => {
    const report = await runOrionCheck({
      exec: ALL_OK,
      projectRoot: "/tmp/orion-check-clean-fixture",
      skipLint: true,
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.stages.map((stage) => stage.id)).toEqual([
      "static-security",
      "dep-audit",
      "mcp-lock",
    ]);
  });

  it("fail-fast: a static violation exits 4 and skips toolchain stages", async () => {
    const fs = await import("node:fs");
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = fs;
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const projectRoot = mkdtempSync(join(tmpdir(), "orion-check-vuln-"));
    const proxyAbs = join(projectRoot, "src", "proxy.ts");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    writeFileSync(
      proxyAbs,
      'import { auth } from "@/lib/auth";\nexport function p() { void auth; }',
      "utf8",
    );
    try {
      const report = await runOrionCheck({
        exec: ALL_OK,
        projectRoot,
        skipTests: true,
        skipTypecheck: true,
        skipLint: true,
      });
      expect(report.ok).toBe(false);
      expect(report.exitCode).toBe(SECURITY_EXIT_CODE);
      const staticStage = report.stages.find((stage) => stage.id === "static-security");
      expect(staticStage?.status).toBe("fail");
      // dep-audit + mcp-lock still ran; the toolchain stages were skipped.
      expect(report.stages.map((stage) => stage.id)).toEqual([
        "static-security",
        "dep-audit",
        "mcp-lock",
      ]);
    } finally {
      rmSync(projectRoot, { force: true, recursive: true });
    }
  });

  it("aggregates lint failure as exit 1 (toolchain failure)", async () => {
    const report = await runOrionCheck({
      exec: execFailingFor("oxlint", 1),
      projectRoot: "/tmp/orion-check-clean-fixture",
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.ok).toBe(false);
    expect(report.exitCode).toBe(TOOLCHAIN_EXIT_CODE);
    const lint = report.stages.find((stage) => stage.id === "lint");
    expect(lint?.status).toBe("fail");
    expect(lint?.output).toContain("simulated oxlint failure");
    // format still ran (lint and format are both part of the lint stage).
    expect(report.stages.find((stage) => stage.id === "format")?.status).toBe("pass");
  });

  it("aggregates typecheck + test failures into exit 1", async () => {
    const report = await runOrionCheck({
      exec: execFailingFor("tsc", 2),
      projectRoot: "/tmp/orion-check-clean-fixture",
      skipLint: true,
      skipTests: true,
    });
    expect(report.exitCode).toBe(TOOLCHAIN_EXIT_CODE);
    expect(report.stages.find((stage) => stage.id === "typecheck")?.status).toBe("fail");
  });

  it("e2e failure also exits 1", async () => {
    const report = await runOrionCheck({
      e2e: true,
      exec: execFailingFor("playwright", 3),
      projectRoot: "/tmp/orion-check-clean-fixture",
      skipTests: true,
      skipTypecheck: true,
      skipLint: true,
    });
    expect(report.exitCode).toBe(TOOLCHAIN_EXIT_CODE);
    expect(report.stages.find((stage) => stage.id === "e2e")?.status).toBe("fail");
  });
});
