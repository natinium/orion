import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runProjectTool } from "@orionstack/exec";

/**
 * Post-format pass for every Orion-generated or updated file (Task 10D STEP 2).
 *
 * Runs `oxfmt --write` over the changed paths. The oxfmt JS bin is resolved
 * from the BUNDLED dependency next to this package first (so a fresh
 * `--no-install` scaffold is STILL formatted — `orion check` passes
 * immediately after `orion init`), falling back to the project's own
 * `node_modules` via the shared exec runner. Both paths run
 * `process.execPath … shell:false` — no `.cmd` shim guesswork, zero
 * `[DEP0190]` warnings.
 *
 * Formatting is cosmetic-but-enforced: the DECISION LOOP's lint gate owns
 * violations; a missing binary everywhere is a no-op, while a real oxfmt
 * failure is surfaced to the caller via the returned result.
 */

/** Outcome of one formatting pass. */
export interface OxfmtFormatResult {
  /** Whether oxfmt ran (`false` when no binary could be resolved at all). */
  readonly ran: boolean;
  /** True when the run exited 0 (or formatting did not run). */
  readonly ok: boolean;
  /** Bounded combined output for diagnostics (empty when ok / not run). */
  readonly output: string;
}

/** Resolves the bundled oxfmt JS bin shipped next to @orionstack/compiler. */
function resolveBundledOxfmtBin(): string | undefined {
  try {
    const req = createRequire(fileURLToPath(import.meta.url));
    const pkgJsonPath = req.resolve("oxfmt/package.json");
    const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const relBin =
      typeof manifest.bin === "string"
        ? manifest.bin
        : (manifest.bin?.["oxfmt"] ?? Object.values(manifest.bin ?? {})[0]);
    if (relBin === undefined) {
      return undefined;
    }
    const absolute = resolve(dirname(pkgJsonPath), relBin);
    return existsSync(absolute) ? absolute : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs the BUNDLED oxfmt with the given argv and cwd. Returns the raw result
 * (no policy) — shared by the formatting pass and the init staging chain.
 */
export function runBundledOxfmt(
  args: readonly string[],
  cwd: string,
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const bin = resolveBundledOxfmtBin();
  if (bin === undefined) {
    return { status: 127, stdout: "", stderr: "bundled oxfmt not resolvable" };
  }
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    shell: false,
  });
  if (result.error !== undefined) {
    return { status: 127, stdout: "", stderr: result.error.message };
  }
  return {
    status: result.status ?? 129,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/**
 * Formats `filePaths` inside `projectRoot` with oxfmt. Missing binary →
 * `{ ran: false, ok: true }` (generated code is emitted pre-formatted); real
 * failures return `{ ok: false }` with the output tail.
 */
export function formatPathsWithOxfmt(
  projectRoot: string,
  filePaths: readonly string[],
): OxfmtFormatResult {
  if (filePaths.length === 0) {
    return { ran: false, ok: true, output: "" };
  }

  const spawnOptions = {
    cwd: projectRoot,
    encoding: "utf8" as const,
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    shell: false as const,
  };

  // 1. The bundled oxfmt next to @orionstack/compiler — always available,
  //    even before the scaffold's own devDependencies are installed.
  const bundled = resolveBundledOxfmtBin();
  if (bundled !== undefined) {
    const result = spawnSync(process.execPath, [bundled, "--write", ...filePaths], spawnOptions);
    if (result.error === undefined) {
      return {
        ran: true,
        ok: result.status === 0,
        output:
          result.status === 0 ? "" : `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-2000),
      };
    }
  }

  // 2. Fallback: the project's own oxfmt via the shared exec runner.
  const result = runProjectTool(projectRoot, "oxfmt", "oxfmt", ["--write", ...filePaths], {
    timeoutMs: 120_000,
  });
  if (result.status === 127) {
    // No oxfmt anywhere — formatting stays cosmetic.
    return { ran: false, ok: true, output: result.stderr };
  }
  return {
    ran: true,
    ok: result.status === 0,
    output: result.status === 0 ? "" : `${result.stdout}\n${result.stderr}`.slice(-2000),
  };
}
