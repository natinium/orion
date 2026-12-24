import { EXIT_CODES, SQUAT_BLOCKLIST } from "@orionstack/core";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";
import { isNodeVersionAtLeast, ORION_NODE_FLOOR } from "../version";

/**
 * `orion doctor` — structured health report for the runtime environment,
 * provider key readiness, and the base-canvas project in the current
 * working directory. Every check is independent; one failing check never
 * hides another's diagnosis.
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

/** Injectable env for provider-key checks (tests). */
export interface DoctorDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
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
  const env = deps.env ?? command.io.env;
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

  // 3. Decision-provider key readiness (BYOK; never resolved here).
  const googleKey =
    typeof env["GOOGLE_GENERATIVE_AI_API_KEY"] === "string" &&
    env["GOOGLE_GENERATIVE_AI_API_KEY"]!.length > 0;
  const geminiKey = typeof env["GEMINI_API_KEY"] === "string" && env["GEMINI_API_KEY"]!.length > 0;
  if (googleKey || geminiKey) {
    checks.push(
      check(
        "provider-key",
        "pass",
        `Google decision provider key present (${googleKey ? "GOOGLE_GENERATIVE_AI_API_KEY" : "GEMINI_API_KEY"}).`,
      ),
    );
  } else {
    checks.push(
      check(
        "provider-key",
        "warn",
        "No GOOGLE_GENERATIVE_AI_API_KEY / GEMINI_API_KEY — AI decision calls will fail loudly (exit 2) until a key is set.",
        "export GOOGLE_GENERATIVE_AI_API_KEY=your-key",
      ),
    );
  }

  // 4. Orion tooling binaries (optional-dependency platform packages).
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

  // 5. Base-canvas health (components.json + globals.css + clean runtime).
  const componentsJsonPath = join(projectRoot, "components.json");
  const globalsCssPath = join(projectRoot, "src", "app", "globals.css");
  const packageJsonPath = join(projectRoot, "package.json");
  if (existsSync(componentsJsonPath) && existsSync(globalsCssPath)) {
    checks.push(
      check(
        "base-canvas",
        "pass",
        "components.json + src/app/globals.css present (shadcn v4 canvas).",
      ),
    );
  } else {
    checks.push(
      check(
        "base-canvas",
        "warn",
        "No shadcn canvas (components.json / src/app/globals.css) — run inside an Orion base project or scaffold one.",
        "orion init my-app",
      ),
    );
  }

  // 6. Dependency squat audit + zero-lock-in sanity.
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
      const dependencies = (packageJson["dependencies"] ?? {}) as Record<string, string>;
      const orionRuntime = Object.keys(dependencies).filter((name) =>
        name.startsWith("@orionstack/"),
      );
      if (orionRuntime.length === 0) {
        checks.push(
          check("zero-lock-in", "pass", "No @orionstack/* runtime dependencies (zero lock-in)."),
        );
      } else {
        checks.push(
          check(
            "zero-lock-in",
            "warn",
            `@orionstack/* runtime dependencies present: ${orionRuntime.join(", ")}.`,
            "Remove them — generated apps are standard Next.js by contract.",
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
