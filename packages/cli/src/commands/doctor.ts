import { EXIT_CODES, OrionManifestSchema, SQUAT_BLOCKLIST } from "@orionstack/core";
import { loadOrionConfig } from "@orionstack/compiler";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";
import { isNodeVersionAtLeast, ORION_NODE_FLOOR } from "../version";

/**
 * `orion doctor` — structured health report for the runtime environment and
 * the project in the current working directory. Every check is independent;
 * one failing check never hides another's diagnosis.
 */

/** Status of one diagnostic check. */
type DoctorCheckStatus = "fail" | "pass" | "warn";

/** One diagnostic entry of the report. */
interface DoctorCheck {
  readonly detail: string;
  readonly fixCommand?: string;
  readonly id: string;
  readonly status: DoctorCheckStatus;
}

/** Structured diagnostic report (also the `--json` payload). */
interface DoctorReport {
  readonly checks: readonly DoctorCheck[];
  readonly ok: boolean;
}

/** Result of one external binary probe. */
interface DoctorProbeResult {
  readonly ok: boolean;
  readonly version?: string;
}

/** Injectable binary probe (defaults to spawnSync). */
type DoctorProbe = (command: string, args: readonly string[]) => DoctorProbeResult;

/** Injectable behaviors for deterministic tests. */
export interface DoctorDeps {
  readonly probe?: DoctorProbe;
}

/** CLI options for `orion doctor`. */
export interface DoctorCommandOptions {
  readonly json?: boolean;
}

/** Probes a binary with `--version` through the real process. */
function defaultProbe(command: string, args: readonly string[]): DoctorProbeResult {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
  });
  if (result.error !== undefined || result.status !== 0) {
    return { ok: false };
  }
  return { ok: true, version: `${result.stdout ?? ""}`.trim().split("\n")[0]?.trim() || undefined };
}

function check(
  id: string,
  status: DoctorCheckStatus,
  detail: string,
  fixCommand?: string,
): DoctorCheck {
  return fixCommand === undefined ? { detail, id, status } : { detail, fixCommand, id, status };
}

/** Audits package.json dependencies against the squat blocklist. */
function auditSquats(packageJson: Record<string, unknown>): string[] {
  const dependencies = {
    ...((packageJson["devDependencies"] ?? {}) as Record<string, string>),
    ...((packageJson["dependencies"] ?? {}) as Record<string, string>),
  };
  return Object.keys(dependencies).filter((name) =>
    (SQUAT_BLOCKLIST as readonly string[]).includes(name.toLowerCase()),
  );
}

/**
 * Runs `orion doctor`. Exit codes: 0 clean (warnings allowed), 1 any failed
 * check, 4 when the dependency audit finds a squat (security).
 */
export async function runDoctor(
  options: DoctorCommandOptions,
  command: CommandContext,
  deps: DoctorDeps = {},
): Promise<number> {
  const { io } = command;
  const probe = deps.probe ?? defaultProbe;
  const projectRoot = command.cwd;
  const checks: DoctorCheck[] = [];

  // 1. Node engine floor.
  const floorLabel = `${ORION_NODE_FLOOR.join(".")}`;
  const nodeOk = isNodeVersionAtLeast(process.versions.node, ORION_NODE_FLOOR);
  checks.push(
    nodeOk
      ? check("node-version", "pass", `Node ${process.versions.node} satisfies >= ${floorLabel}`)
      : check(
          "node-version",
          "fail",
          `Node ${process.versions.node} is below the required >= ${floorLabel}`,
          "Upgrade Node.js from https://nodejs.org",
        ),
  );

  // 2. pnpm availability.
  const pnpm = probe("pnpm", ["--version"]);
  checks.push(
    pnpm.ok
      ? check("pnpm", "pass", `pnpm ${pnpm.version ?? "(unknown)"} available`)
      : check("pnpm", "fail", "pnpm is not reachable on PATH", "npm install -g pnpm@10"),
  );

  // 3. orion.json manifest validity.
  const manifestPath = join(projectRoot, "orion.json");
  if (!existsSync(manifestPath)) {
    checks.push(
      check(
        "manifest",
        "warn",
        "No orion.json in this directory — run inside an Orion project or scaffold one.",
        "orion init my-app --db libsql --deploy vercel --yes",
      ),
    );
  } else {
    try {
      OrionManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
      checks.push(check("manifest", "pass", "orion.json is present and schema-valid"));
    } catch (cause) {
      checks.push(
        check(
          "manifest",
          "fail",
          `orion.json failed validation: ${cause instanceof Error ? cause.message : String(cause)}`,
          "Regenerate it with `orion sync` or re-run `orion init` in a fresh directory.",
        ),
      );
    }
  }

  // 4. orion.config.ts loads through the real config loader.
  const configPath = join(projectRoot, "orion.config.ts");
  if (existsSync(configPath)) {
    try {
      const loaded = await loadOrionConfig(projectRoot);
      checks.push(
        check(
          "config",
          "pass",
          `orion.config.ts loaded (app: ${loaded.config.app.name}, ${loaded.config.plugins.length} plugin(s), db: ${loaded.config.db})`,
        ),
      );
    } catch (cause) {
      checks.push(
        check(
          "config",
          "fail",
          `orion.config.ts failed to load: ${cause instanceof Error ? cause.message : String(cause)}`,
          "orion doctor --json (inspect details), then fix the reported specifier",
        ),
      );
    }
  } else {
    checks.push(
      check(
        "config",
        "warn",
        "No orion.config.ts — not an Orion project root.",
        "orion init my-app",
      ),
    );
  }

  // 5. Orion tooling binaries (optional-dependency platform packages).
  for (const tool of ["oxlint", "oxfmt", "oxlint-tsgolint"] as const) {
    const result = probe(tool, ["--version"]);
    if (result.ok) {
      checks.push(
        check(`tooling:${tool}`, "pass", `${tool} ${result.version ?? ""} available`.trimEnd()),
      );
    } else {
      checks.push(
        check(
          `tooling:${tool}`,
          "warn",
          `${tool} binary not reachable — optional platform dependency may be missing (npm #4828 fallback).`,
          "pnpm install",
        ),
      );
    }
  }

  // 6. Dependency squat audit.
  const packageJsonPath = join(projectRoot, "package.json");
  if (existsSync(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<
        string,
        unknown
      >;
      const squats = auditSquats(packageJson);
      if (squats.length === 0) {
        checks.push(check("deps-squat", "pass", "No squat-blocklisted dependencies found."));
      } else {
        checks.push(
          check(
            "deps-squat",
            "fail",
            `Blocked dependencies present: ${squats.join(", ")}`,
            "Remove the blocked packages, then run `pnpm install`",
          ),
        );
      }
    } catch (cause) {
      checks.push(
        check(
          "deps-squat",
          "fail",
          `package.json unreadable: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  } else {
    checks.push(check("deps-squat", "warn", "No package.json in this directory."));
  }

  // 7. MCP lockfile health.
  const lockPath = join(projectRoot, ".orion", "mcp-lock.json");
  if (!existsSync(lockPath)) {
    checks.push(
      check(
        "mcp-lock",
        "warn",
        "No .orion/mcp-lock.json — MCP tool hashes are not pinned yet.",
        "orion sync",
      ),
    );
  } else {
    try {
      const lockfile = JSON.parse(readFileSync(lockPath, "utf8")) as unknown;
      const entries = Object.entries(lockfile ?? {});
      const valid = entries.every(
        ([name, hash]) =>
          typeof name === "string" && typeof hash === "string" && hash.length === 64,
      );
      if (!valid) {
        checks.push(
          check("mcp-lock", "fail", ".orion/mcp-lock.json has malformed entries.", "orion sync"),
        );
      } else {
        checks.push(
          check("mcp-lock", "pass", `.orion/mcp-lock.json pins ${entries.length} tool hash(es).`),
        );
      }
    } catch (cause) {
      checks.push(
        check(
          "mcp-lock",
          "fail",
          `.orion/mcp-lock.json is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
          "orion sync",
        ),
      );
    }
  }

  const failed = checks.filter((entry) => entry.status === "fail");
  const squatted = failed.some((entry) => entry.id === "deps-squat");
  const report: DoctorReport = { checks, ok: failed.length === 0 };

  if (isJsonRequested(options)) {
    writeJsonData(io, "doctor", { ...report });
  } else {
    io.stderr("◆ Orion doctor\n");
    for (const entry of checks) {
      const mark = entry.status === "pass" ? "✔" : entry.status === "warn" ? "▲" : "✗";
      io.stderr(
        `  ${mark} ${entry.id}: ${entry.detail}${entry.fixCommand === undefined ? "" : `  (fix: ${entry.fixCommand})`}\n`,
      );
    }
    io.stderr(
      failed.length === 0 ? "✔ All checks passed.\n" : `✗ ${failed.length} check(s) failed.\n`,
    );
  }

  if (!report.ok) {
    return squatted ? EXIT_CODES.SECURITY_VIOLATION : EXIT_CODES.RUNTIME_ERROR;
  }
  return EXIT_CODES.OK;
}
