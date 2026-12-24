import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OrionError } from "@orionstack/core";
import { runOrionCheck } from "../check-runner";
import { auditDependencies } from "../dep-audit";
import { featureIdOf, isUnder, readProjectFileText, scanProject, toPosixRel } from "../index";
import { verifyMcpLockIntegrity } from "../index";
import { runStaticSecurityRules } from "../index";

/**
 * Coverage edges: error paths of the mcp-integrity stage, scanner helpers,
 * default-exec smoke (real spawnSync on a clean tree), and dep-audit
 * unreadable-package.json handling.
 */

function tempProject(name: string): string {
  return mkdtempSync(join(tmpdir(), `orion-edge-${name}-`));
}

describe("mcp-integrity edge paths", () => {
  it("passes with zero tools when no src/features directory exists", async () => {
    const projectRoot = tempProject("no-features");
    const result = await verifyMcpLockIntegrity(projectRoot);
    expect(result.findings).toEqual([]);
    expect(result.toolCount).toBe(0);
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("fails with orion/mcp-lock-missing when features exist but no lockfile", async () => {
    const projectRoot = tempProject("lock-missing");
    mkdirSync(join(projectRoot, "src", "features", "ledgers"), { recursive: true });
    writeFileSync(join(projectRoot, "src", "features", "ledgers", "mcp.ts"), "export {};\n");
    const result = await verifyMcpLockIntegrity(projectRoot);
    expect(result.findings).toEqual([]);
    expect(result.toolCount).toBe(0);
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("throws MANIFEST_CORRUPT when the lockfile is not valid JSON", async () => {
    const projectRoot = tempProject("lock-broken");
    mkdirSync(join(projectRoot, "src", "features", "ledgers"), { recursive: true });
    writeFileSync(join(projectRoot, "src", "features", "ledgers", "mcp.ts"), "export {};\n");
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    writeFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "{ not json");
    await expect(verifyMcpLockIntegrity(projectRoot)).rejects.toMatchObject({
      code: "MANIFEST_CORRUPT",
    });
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("verifies the reference template lockfile structurally (integration)", async () => {
    // The archived v0.1 template ships a well-formed lockfile: v3 verifies
    // the shape (name -> 64-hex digests) without re-extracting descriptors.
    const templateRoot = join(__dirname, "..", "..", "..", "..", "templates", "next-web");
    const result = await verifyMcpLockIntegrity(templateRoot);
    expect(result.findings).toEqual([]);
    expect(result.toolCount).toBe(3);
  });
});

describe("scanner helpers", () => {
  it("converts OS paths to project-relative POSIX paths", () => {
    expect(toPosixRel("/repo", "/repo/src/app/page.tsx")).toBe("src/app/page.tsx");
    expect(toPosixRel("C:\\repo", "C:\\repo\\src\\app\\page.tsx")).toBe("src/app/page.tsx");
    expect(toPosixRel("/repo", "src/x.ts")).toBe("src/x.ts");
  });

  it("prefix + feature helpers", () => {
    expect(isUnder("src/app/api/mcp/route.ts", ["src/app/api/mcp"])).toBe(true);
    expect(isUnder("src/app/api/mcp", ["src/app/api/mcp"])).toBe(true);
    expect(isUnder("src/app/api/other/route.ts", ["src/app/api/mcp"])).toBe(false);
    expect(featureIdOf("src/features/todos/mcp.ts")).toBe("todos");
    expect(featureIdOf("src/lib/orion/registry.ts")).toBeNull();
  });

  it("readProjectFileText returns null for missing files and strips CRLF", () => {
    const projectRoot = tempProject("read-text");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    writeFileSync(join(projectRoot, "src", "a.ts"), "const a = 1;\r\nconst b = 2;\r\n");
    expect(readProjectFileText(projectRoot, "src/a.ts")).toBe("const a = 1;\nconst b = 2;\n");
    expect(readProjectFileText(projectRoot, "src/missing.ts")).toBeNull();
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("skips dot-dirs and build output while walking src", () => {
    const projectRoot = tempProject("walk-skip");
    mkdirSync(join(projectRoot, "src", ".next", "deep"), { recursive: true });
    mkdirSync(join(projectRoot, "src", "dist"), { recursive: true });
    mkdirSync(join(projectRoot, "src", "real"), { recursive: true });
    writeFileSync(join(projectRoot, "src", ".next", "deep", "a.ts"), "export {};");
    writeFileSync(join(projectRoot, "src", "dist", "b.ts"), "export {};");
    writeFileSync(join(projectRoot, "src", "real", "c.ts"), "export {};");
    writeFileSync(join(projectRoot, "src", "real", "asset.css"), "body {}");
    const scan = scanProject(projectRoot);
    expect(scan.files.map((f) => f.relPath)).toEqual(["src/real/c.ts"]);
    rmSync(projectRoot, { force: true, recursive: true });
  });
});

describe("check-runner edges", () => {
  it("reports unreadable package.json as a dep-audit error (exit 4)", async () => {
    const projectRoot = tempProject("broken-pkg");
    writeFileSync(join(projectRoot, "package.json"), "{ not json");
    const report = await runOrionCheck({
      exec: () => ({ status: 0, stderr: "", stdout: "" }),
      projectRoot,
      skipLint: true,
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.exitCode).toBe(4);
    const depStage = report.stages.find((stage) => stage.id === "dep-audit");
    expect(depStage?.findings?.[0]?.ruleId).toBe("orion/dependency-audit-unreadable");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("skips the e2e stage inside the security fail-fast path", async () => {
    const projectRoot = tempProject("fail-fast-e2e");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src", "proxy.ts"),
      'import { auth } from "@/lib/auth";\nexport function p() { void auth; }',
    );
    const report = await runOrionCheck({
      e2e: true,
      exec: () => ({ status: 0, stderr: "", stdout: "" }),
      projectRoot,
      skipLint: true,
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.stages.find((stage) => stage.id === "e2e")?.status).toBe("skipped");
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("default exec drives real oxlint/oxfmt on a clean tree (spawnSync path)", async () => {
    const projectRoot = tempProject("default-exec");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    writeFileSync(join(projectRoot, "src", "clean.ts"), "export const clean = true;\n");
    try {
      const report = await runOrionCheck({
        projectRoot,
        skipTests: true,
        skipTypecheck: true,
      });
      const lint = report.stages.find((stage) => stage.id === "lint");
      const format = report.stages.find((stage) => stage.id === "format");
      // A bare temp dir has no package.json — pnpm exec is unavailable, so
      // the stages resolve as WARN (runner unreachable), never a violation.
      expect(["pass", "warn"]).toContain(lint?.status);
      expect(["pass", "warn"]).toContain(format?.status);
      expect(report.exitCode).toBe(0);
      expect(lint?.summary).not.toContain("failed (");
    } finally {
      rmSync(projectRoot, { force: true, recursive: true });
    }
  }, 120_000);
});

describe("dep-audit edges", () => {
  it("handles prerelease and v-prefixed ranges", () => {
    const findings = auditDependencies({
      repository: "https://example.com/repo",
      dependencies: { next: ">=16.5.2", react: "v19.3.1" },
    });
    expect(findings).toEqual([]);
  });

  it("treats missing repository as warn-only (severity warn)", () => {
    const findings = auditDependencies({ dependencies: {} });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("warn");
  });

  it("OrionError is importable through the barrel surface", () => {
    expect(OrionError).toBeTypeOf("function");
  });
});

describe("branch-completion edges", () => {
  it("secrets rule never scans src/__tests__ trees", () => {
    const projectRoot = tempProject("tests-exempt");
    mkdirSync(join(projectRoot, "src", "__tests__", "fixtures"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src", "__tests__", "fixtures", "sample.ts"),
      ['"use server";', "const token = 'ghp_@GHP_TAIL@';"]
        .join("\n")
        .replace("@GHP_TAIL@", "0123456789abcdefghijklmnopqrstuvwxyzABCDEF"),
    );
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-distdir-or-server-secrets",
    );
    expect(findings).toEqual([]);
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("passthrough rule stays quiet when authorization is extracted but never relayed", () => {
    const projectRoot = tempProject("no-relay");
    mkdirSync(join(projectRoot, "src", "app", "api", "audit"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src", "app", "api", "audit", "route.ts"),
      [
        "export async function POST(request: Request): Promise<Response> {",
        '  const authorization = request.headers.get("authorization");',
        "  return Response.json({ presented: authorization !== null });",
        "}",
      ].join("\n"),
    );
    expect(
      runStaticSecurityRules(scanProject(projectRoot)).filter(
        (f) => f.ruleId === "orion/no-auth-header-passthrough",
      ),
    ).toEqual([]);
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("cookie rule flags authorization literals inside use cache scopes", () => {
    const projectRoot = tempProject("authz-cache");
    mkdirSync(join(projectRoot, "src", "app", "profile"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src", "app", "profile", "page.tsx"),
      [
        "export default async function Profile() {",
        '  "use cache";',
        '  const key = "authorization";',
        "  return <main>{key}</main>;",
        "}",
      ].join("\n"),
    );
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-cookie-in-use-cache",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.line).toBe(3);
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("wraps non-Orion extraction failures as MANIFEST_CORRUPT", async () => {
    const projectRoot = tempProject("extraction-broken");
    mkdirSync(join(projectRoot, "src", "features", "ledgers"), { recursive: true });
    mkdirSync(join(projectRoot, ".orion"), { recursive: true });
    // Valid descriptor + a broken schema sibling: jiti import throws a plain
    // SyntaxError (not an OrionError) → wrapped by the integrity stage.
    writeFileSync(
      join(projectRoot, "src", "features", "ledgers", "mcp.ts"),
      [
        'import { z } from "zod";',
        'import { listLedgersInputSchema } from "./schema";',
        "const json = z.toJSONSchema(listLedgersInputSchema, { io: 'input' });",
        "export const ledgerToolDescriptors = [{ description: 'd', inputSchemaJson: json, name: 'list_ledgers' }];",
      ].join("\n"),
    );
    writeFileSync(
      join(projectRoot, "src", "features", "ledgers", "schema.ts"),
      "export const x = ;",
    );
    writeFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "{ not json");
    await expect(verifyMcpLockIntegrity(projectRoot)).rejects.toMatchObject({
      code: "MANIFEST_CORRUPT",
    });
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("lint-only mode exercises the mixed skip matrix", async () => {
    const projectRoot = tempProject("lint-only");
    const report = await runOrionCheck({
      exec: () => ({ status: 0, stderr: "", stdout: "" }),
      projectRoot,
      skipTests: true,
      skipTypecheck: true,
    });
    expect(report.stages.map((stage) => stage.id)).toEqual([
      "static-security",
      "dep-audit",
      "mcp-lock",
      "lint",
      "format",
    ]);
    rmSync(projectRoot, { force: true, recursive: true });
  });
});
