import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { ScaffoldDecisions } from "@orionstack/ai";

/**
 * OFFICIAL `create-next-app` scaffold driver (Task 10D STEP 1).
 *
 * Orion ships ZERO vendored templates: `orion init` spawns the official
 * `create-next-app@<pinned>` CLI (pinned to the exact `next` release the
 * pipeline compiles against) and layers the minimal Orion overlay on top of
 * the authentic generated output. Nothing here hand-authors framework files
 * — `postcss` wiring, `.gitignore`, `favicon.ico`, `globals.css`, the Geist
 * layout, and `next-env.d.ts` all come from Vercel's own tool.
 *
 * The CLI is resolved as a real dependency of this package via
 * `createRequire` and executed with `process.execPath` (`shell: false`) —
 * the Task 10D cross-OS spawn policy: no `.cmd` shim lookups, no
 * `[DEP0190]` warnings, works identically on Windows / macOS / Linux.
 */

/** Pinned official create-next-app release (matches `next@16.5.3`). */
export const OFFICIAL_CREATE_NEXT_APP_VERSION = "16.5.3";

/** npm package name of the official scaffold CLI. */
export const CREATE_NEXT_APP_PACKAGE = "create-next-app";

/** Flags the compiler pipeline structurally requires — never decided. */
export const REQUIRED_CNA_FLAGS: readonly string[] = [
  "--ts",
  "--tailwind",
  "--app",
  "--src-dir",
  "--import-alias",
  "@/*",
  "--skip-install",
  "--yes",
  // Git is initialized by Orion AFTER the guarded flush (the official CLI
  // runs inside a temp dir, so its own git init would be discarded).
  "--disable-git",
];

/**
 * Builds the exact official create-next-app argv for the decided inputs.
 * Deterministic: the same decisions always produce the same flags.
 */
export function officialCnaFlags(decisions: ScaffoldDecisions): readonly string[] {
  const flags = [...REQUIRED_CNA_FLAGS, `--use-${decisions.packageManager}`];
  if (decisions.reactCompiler) {
    flags.push("--react-compiler");
  }
  return flags;
}

/**
 * Resolves the pinned official `create-next-app` JS entry from THIS package
 * (monorepo workspace install or published `node_modules` adjacency).
 */
export function resolveCreateNextAppBin(): string {
  let pkgJsonPath: string;
  try {
    const req = createRequire(fileURLToPath(import.meta.url));
    pkgJsonPath = req.resolve(`${CREATE_NEXT_APP_PACKAGE}/package.json`);
  } catch (error) {
    throw new OrionError(
      `The official ${CREATE_NEXT_APP_PACKAGE}@${OFFICIAL_CREATE_NEXT_APP_VERSION} package is not installed next to @orionstack/compiler.`,
      {
        code: "CONFIG_INVALID",
        details: { cause: error instanceof Error ? error.message : String(error) },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
        fixCommand: "pnpm install (installs the pinned create-next-app dependency)",
      },
    );
  }
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    version?: string;
    bin?: string | Record<string, string>;
  };
  if (manifest.version !== OFFICIAL_CREATE_NEXT_APP_VERSION) {
    throw new OrionError(
      `create-next-app version drift: pinned ${OFFICIAL_CREATE_NEXT_APP_VERSION}, found ${manifest.version ?? "unknown"}.`,
      {
        code: "CONFIG_INVALID",
        details: { found: manifest.version, pinned: OFFICIAL_CREATE_NEXT_APP_VERSION },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      },
    );
  }
  const binField = manifest.bin;
  const relBin =
    typeof binField === "string"
      ? binField
      : (binField?.[CREATE_NEXT_APP_PACKAGE] ?? Object.values(binField ?? {})[0]);
  if (relBin === undefined) {
    throw new OrionError(
      "create-next-app package.json carries no bin entry — cannot drive the official CLI.",
      { code: "CONFIG_INVALID", exitCode: EXIT_CODES.RUNTIME_ERROR },
    );
  }
  const absolute = resolve(dirname(pkgJsonPath), relBin);
  if (!existsSync(absolute)) {
    throw new OrionError(`create-next-app bin entry missing on disk: ${absolute}`, {
      code: "CONFIG_INVALID",
      exitCode: EXIT_CODES.RUNTIME_ERROR,
    });
  }
  return absolute;
}

/** Result of one official scaffold run. */
export interface CreateNextAppRunResult {
  /** Absolute directory holding the generated app (caller cleans up). */
  readonly dir: string;
  /** The exact argv used (telemetry + dry-run reporting). */
  readonly flags: readonly string[];
  /** Resolved create-next-app version (always the pinned one). */
  readonly version: string;
}

/** Injectable runner signature (tests replace the real spawn). */
export type CreateNextAppRunner = (
  options: CreateNextAppRunOptions,
) => Promise<CreateNextAppRunResult>;

export interface CreateNextAppRunOptions {
  /** Project name (passed as the create-next-app directory argument). */
  readonly projectName: string;
  /** Decided scaffold inputs (package manager, react compiler). */
  readonly decisions: ScaffoldDecisions;
  /** Spawn override (tests inject a fake generator). */
  readonly spawnFn?: typeof spawnSync;
}

/**
 * Runs the OFFICIAL `create-next-app` into a fresh temp parent directory
 * with `--skip-install`. Returns the generated app directory — the caller
 * reads its output into the init VFS and removes the temp tree.
 */
export async function runOfficialCreateNextApp(
  options: CreateNextAppRunOptions,
): Promise<CreateNextAppRunResult> {
  const bin = resolveCreateNextAppBin();
  const flags = officialCnaFlags(options.decisions);
  const parentDir = mkdtempSync(join(tmpdir(), "orion-cna-"));
  const spawnFn = options.spawnFn ?? spawnSync;
  const result = spawnFn(process.execPath, [bin, options.projectName, ...flags], {
    cwd: parentDir,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  const generatedDir = join(parentDir, options.projectName);
  if (result.status !== 0 || !existsSync(join(generatedDir, "package.json"))) {
    rmSync(parentDir, { recursive: true, force: true });
    throw new OrionError(
      `The official create-next-app scaffold failed (exit ${result.status ?? "spawn error"}).`,
      {
        code: "INTERNAL_ERROR",
        details: {
          flags: [options.projectName, ...flags],
          output: output.slice(-4000),
        },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
        fixCommand: "Retry `orion init` — the official scaffold runs with --skip-install.",
      },
    );
  }
  return { dir: generatedDir, flags, version: OFFICIAL_CREATE_NEXT_APP_VERSION };
}
