import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../index";
import { makeIo, envelope } from "./helpers";

/**
 * `orion check` command surface: JSON envelope contract, exit codes 0/4/1,
 * skip flags, and the human diagnostics stream separation.
 */

function cleanProject(): string {
  const root = mkdtempSync(join(tmpdir(), "orion-cli-check-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "check-clean",
      private: true,
      repository: "https://github.com/natinium/orion",
      dependencies: { next: "16.5.3", react: "19.3.1" },
    }),
    "utf8",
  );
  return root;
}

describe("orion check", () => {
  it("passes a clean project with a --json envelope on stdout (exit 0)", async () => {
    const root = cleanProject();
    const io = makeIo({}, false);
    const code = await runCli(["check", root, "--skip-lint", "--skip-typecheck", "--json"], {
      binName: "orion",
      io,
    });
    expect(code).toBe(0);
    const parsed = envelope<{
      ok: boolean;
      exitCode: number;
      stages: { id: string; status: string }[];
    }>(io);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.ok).toBe(true);
    expect(parsed.data.exitCode).toBe(0);
    const stageIds = parsed.data.stages.map((stage) => stage.id);
    expect(stageIds).toContain("static-security");
    expect(stageIds).toContain("dep-audit");
    expect(stageIds).toContain("mcp-lock");
    // skipped stages are still reported
    expect(stageIds).not.toContain("lint");
    expect(io.out()).not.toContain("✓");
    rmSync(root, { force: true, recursive: true });
  }, 60_000);

  it("emits a SECURITY_VIOLATION envelope on stdout with exit 4", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-cli-check-vuln2-"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "x", dependencies: { autumn: "^1.0.0" } }),
      "utf8",
    );
    const srcAbs = join(root, "src");
    const { mkdirSync, writeFileSync: wf } = await import("node:fs");
    mkdirSync(srcAbs, { recursive: true });
    wf(
      join(srcAbs, "proxy.ts"),
      'import { auth } from "@/lib/auth";\nexport function p() { void auth; }',
      "utf8",
    );
    const io = makeIo({}, false);
    const code = await runCli(
      ["check", root, "--skip-lint", "--skip-typecheck", "--skip-tests", "--json"],
      {
        binName: "orion",
        io,
      },
    );
    expect(code).toBe(4);
    const raw = JSON.parse(io.out()) as {
      ok: boolean;
      error: {
        code: string;
        details: {
          report: { stages: { id: string; status: string; findings: { ruleId: string }[] }[] };
        };
      };
    };
    expect(raw.ok).toBe(false);
    expect(raw.error.code).toBe("SECURITY_VIOLATION");
    const depStage = raw.error.details.report.stages.find((stage) => stage.id === "dep-audit");
    expect((depStage?.findings ?? []).map((finding) => finding.ruleId)).toContain(
      "orion/no-squat-dependency",
    );
    rmSync(root, { force: true, recursive: true });
  }, 60_000);

  it("human diagnostics go to stderr without --json", async () => {
    const root = cleanProject();
    const io = makeIo({}, false);
    const code = await runCli(["check", root, "--skip-lint", "--skip-typecheck", "--skip-tests"], {
      binName: "orion",
      io,
    });
    expect(code).toBe(0);
    expect(io.err()).toContain("✔ orion check passed");
    expect(io.out()).toBe("");
    rmSync(root, { force: true, recursive: true });
  }, 60_000);

  it("--quiet suppresses diagnostics entirely", async () => {
    const root = cleanProject();
    const io = makeIo({}, false);
    const code = await runCli(
      ["check", root, "--skip-lint", "--skip-typecheck", "--skip-tests", "--quiet"],
      { binName: "orion", io },
    );
    expect(code).toBe(0);
    expect(io.err()).toBe("");
    expect(io.out()).toBe("");
    rmSync(root, { force: true, recursive: true });
  }, 60_000);
});
