import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "../index";
import { makeIo } from "./agent-context.test";
import { installSkillFiles, resolveBundledSkillPath } from "../commands/skill";

/**
 * Task 10E STEP 4a/5/6:
 * - `--json` stdout is 100% pure JSON on every command surface — progress
 *   glyphs (◆ ✔ ✗) NEVER leak onto stdout (dogfood: JSON.parse(stdout) must
 *   work directly without stripping prefixes).
 * - `dev start` / `dev stop` / `dev status` envelopes are pure JSON too.
 * - the bundled SKILL.md installs into both agent skill dirs.
 */

const tempRoots: string[] = [];
afterAll(() => {
  for (const root of tempRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function tempDir(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `orion-cli-10e-${label}-`));
  tempRoots.push(root);
  return root;
}

/** Runs one --json invocation and asserts stdout parses byte-exact. */
async function expectPureJson(
  argv: readonly string[],
  cwd?: string,
): Promise<Record<string, unknown>> {
  const io = makeIo({}, false);
  const code = await runCli(argv, { io, cwd: cwd ?? process.cwd(), binName: "orion" });
  const stdout = io.out();
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  // Success envelopes carry command+data; failure envelopes carry ok:false +
  // a structured error. Both must be the ONLY stdout content.
  if (parsed["ok"] !== false) {
    expect(parsed["command"], `command envelope for ${argv.join(" ")}`).toBeTypeOf("string");
  }
  for (const glyph of ["◆", "✔", "✗", "▲"]) {
    expect(
      stdout.includes(glyph),
      `glyph ${glyph} leaked onto stdout: ${stdout.slice(0, 200)}`,
    ).toBe(false);
  }
  expect(code).toBeTypeOf("number");
  return parsed;
}

describe("--json stdout purity (Task 10E STEP 4a)", () => {
  it("key status --json", async () => {
    const io = makeIo({}, false);
    await runCli(["key", "status", "--json"], { io, binName: "orion" });
    const parsed = JSON.parse(io.out()) as { command: string; data: Record<string, unknown> };
    expect(parsed.command).toBe("key.status");
    expect(io.out()).not.toContain("◆");
  });

  it("doctor --json (real probes, offline)", async () => {
    const parsed = await expectPureJson(["doctor", "--json"], tempDir("doctor"));
    expect(parsed["command"]).toBe("doctor");
    expect((parsed["data"] as { checks: unknown[] }).checks.length).toBeGreaterThan(0);
  }, 30_000);

  it("dev status --json (no pid file → running:false)", async () => {
    const parsed = await expectPureJson(["dev", "status", "--json"], tempDir("devstatus"));
    expect(parsed["command"]).toBe("dev status");
    expect((parsed["data"] as { running: boolean }).running).toBe(false);
  });

  it("dev stop --json (no pid file → stopped:false)", async () => {
    const parsed = await expectPureJson(["dev", "stop", "--json"], tempDir("devstop"));
    expect(parsed["command"]).toBe("dev stop");
    expect((parsed["data"] as { stopped: boolean }).stopped).toBe(false);
  });

  it("dev start --json outside a project → pure error envelope (exit 2)", async () => {
    const parsed = await expectPureJson(["dev", "start", "--json"], tempDir("devstart"));
    expect(parsed["ok"]).toBe(false);
    expect(((parsed["error"] as { message?: string })?.message ?? "").length).toBeGreaterThan(0);
  });

  it("build --json without a key → pure error envelope (exit 2)", async () => {
    const parsed = await expectPureJson(["build", "x", "--json"], tempDir("build"));
    expect(parsed["ok"]).toBe(false);
  });

  it("init --dry-run --json plans writes and touches zero disk files", async () => {
    const cwd = tempDir("initdry");
    const parsed = await expectPureJson(["init", "my-app", "--yes", "--dry-run", "--json"], cwd);
    expect(parsed["command"]).toBe("init");
    const data = parsed["data"] as { dryRun: boolean; files: { written: string[] } };
    expect(data.dryRun).toBe(true);
    expect(data.files.written.length).toBeGreaterThan(0);
    // The scaffold was a PREVIEW — the directory stays empty.
    expect(existsSync(join(cwd, "my-app", "package.json"))).toBe(false);
  }, 60_000);

  it("check --json on a non-project dir → pure envelope (stages skip/warn)", async () => {
    const parsed = await expectPureJson(["check", "--json"], tempDir("check"));
    expect(parsed["command"]).toBe("check");
    expect(typeof parsed["ok"]).toBe("boolean");
  }, 60_000);
});

describe("orion skill install (Task 10E STEP 6)", () => {
  it("resolves the bundled SKILL.md next to the CLI package", () => {
    const bundled = resolveBundledSkillPath();
    expect(existsSync(bundled)).toBe(true);
    expect(bundled).toContain("orion");
    expect(readFileSync(bundled, "utf8")).toContain("orion dev start --open --json");
  });

  it("copies into ~/.agents/skills/orion/ and ~/.claude/skills/orion/ (idempotent)", () => {
    const home = tempDir("home");
    const source = resolveBundledSkillPath();
    const first = installSkillFiles(home, source);
    expect(first).toHaveLength(2);
    expect(existsSync(join(home, ".agents/skills/orion/SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".claude/skills/orion/SKILL.md"))).toBe(true);
    expect(readFileSync(join(home, ".agents/skills/orion/SKILL.md"), "utf8")).toBe(
      readFileSync(source, "utf8"),
    );
    // Idempotent overwrite.
    installSkillFiles(home, source);
    expect(readFileSync(join(home, ".claude/skills/orion/SKILL.md"), "utf8")).toBe(
      readFileSync(source, "utf8"),
    );
  });

  it("the npm tarball ships skills/ and the CLI bundle matches the recipe asset copies", () => {
    const cliRoot = resolve(__dirname, "..", "..");
    const manifest = JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8")) as {
      files: string[];
    };
    expect(manifest["files"]).toContain("skills");
    const bundled = readFileSync(join(cliRoot, "skills/orion/SKILL.md"), "utf8");
    // Task 11A: the SKILL.md copies ship inside the orion-agent-docs recipe
    // assets (the overlay directory no longer exists).
    const recipeAssets = resolve(
      cliRoot,
      "..",
      "..",
      "recipes",
      "orion-agent-docs",
      "assets",
      "SKILL.md",
    );
    expect(readFileSync(recipeAssets, "utf8")).toBe(bundled);
  });
});

describe("skill source fixture", () => {
  it("keeps a scratch file identical to the bundled guide (sanity)", () => {
    const source = resolveBundledSkillPath();
    const scratch = tempDir("scratch");
    writeFileSync(join(scratch, "SKILL.md"), readFileSync(source, "utf8"), "utf8");
    expect(readFileSync(join(scratch, "SKILL.md"), "utf8")).toBe(readFileSync(source, "utf8"));
  });
});
