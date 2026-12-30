import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { runOrionCheck } from "@orionstack/security";
import { defaultGate } from "../commands/build";

/**
 * Task 11I FIX 2 — the lint-gate PARITY contract: `orion build`'s lint gate
 * and `orion check`'s oxlint stage must produce IDENTICAL pass/fail on the
 * SAME project. build used to run `oxlint --type-aware .` while check runs
 * `oxlint .` — the type-aware variant enables TS-service rules the
 * scaffolded app fails, so build reported `lintOk: false` (pushing the
 * completion threshold up until the circuit breaker fired) while `orion
 * check` passed `oxlint` on the identical canvas.
 *
 * Both gates spawn the REAL oxlint binary here (symlinked into the fixture)
 * — clean project → both pass; broken project → both fail. A source guard
 * additionally pins the shared `ORION_LINT_ARGS` so the flags can never
 * drift apart again.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-lint-parity-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

/** Resolves the workspace oxlint package dir and symlinks it into the fixture. */
function fixtureProject(name: string, source: string): string {
  const root = join(tempRoot, name);
  mkdirSync(join(root, "node_modules"), { recursive: true });
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ name, private: true })}\n`);
  const requireFromRoot = createRequire(join(__dirname, "..", "..", "..", "..", "package.json"));
  const oxlintPkgJson = requireFromRoot.resolve("oxlint/package.json");
  symlinkSync(join(oxlintPkgJson, ".."), join(root, "node_modules", "oxlint"), "dir");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "index.ts"), source);
  return root;
}

describe("lint gate parity: build vs orion check (Task 11I FIX 2)", () => {
  it("a CLEAN project passes BOTH gates identically (real oxlint, same args)", async () => {
    const root = fixtureProject("clean", `export const one = 1;\n`);
    const buildGate = defaultGate(root, "lint");
    const check = await runOrionCheck({ projectRoot: root, skipTypecheck: true, skipTests: true });
    const checkLint = check.stages.find((stage) => stage.id === "lint");
    expect(buildGate.ok).toBe(true);
    expect(checkLint?.status).toBe("pass");
    // Identical verdicts on the identical project.
    expect(buildGate.ok).toBe(checkLint?.status === "pass");
  }, 120_000);

  it("a BROKEN project fails BOTH gates identically (real oxlint, same args)", async () => {
    const root = fixtureProject("broken", `const const const;\n`);
    const buildGate = defaultGate(root, "lint");
    const check = await runOrionCheck({ projectRoot: root, skipTypecheck: true, skipTests: true });
    const checkLint = check.stages.find((stage) => stage.id === "lint");
    expect(buildGate.ok).toBe(false);
    expect(checkLint?.status).toBe("fail");
    // Identical verdicts on the identical project.
    expect(buildGate.ok).toBe(checkLint?.status === "pass");
    // The failure is never an opaque boolean — the build gate carries the tail.
    expect(buildGate.output.length).toBeGreaterThan(0);
  }, 120_000);

  it("source guard: build + verify-gate share ORION_LINT_ARGS (no --type-aware drift)", () => {
    // build.ts's defaultGate must run the shared ORION_LINT_ARGS.
    const buildSource = readFileSync(join(__dirname, "..", "commands", "build.ts"), "utf8");
    expect(buildSource).toContain("ORION_LINT_ARGS");
    expect(buildSource).not.toContain('"oxlint", "oxlint", ["--type-aware"');
    // The harness verify-gate must too.
    const coreSource = readFileSync(
      join(__dirname, "..", "..", "..", "harness", "src", "orchestrator", "workers", "core.ts"),
      "utf8",
    );
    expect(coreSource).toContain("ORION_LINT_ARGS");
    expect(coreSource).not.toContain('"oxlint", "oxlint", ["--type-aware"');
    // The canonical args live in ONE place next to `orion check`'s stage list.
    const securitySource = readFileSync(
      join(__dirname, "..", "..", "..", "security", "src", "check-runner.ts"),
      "utf8",
    );
    expect(securitySource).toContain('export const ORION_LINT_ARGS: readonly string[] = ["."];');
  });
});
