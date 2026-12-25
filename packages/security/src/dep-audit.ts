import { SQUAT_BLOCKLIST, SQUAT_SUGGESTIONS } from "@orionstack/core";
import type { SecurityFinding } from "./types";

/**
 * Dependency audit: squat-package rejection, repository metadata presence,
 * and minimum safe versions for the supply-chain-sensitive surface
 * (Next.js / React / MCP SDK) grounded in the Dec 2026 advisory set.
 */

/** Exact minimum safe floors (semver, compared numerically). */
const FLOORS = {
  // Next 15.x requires >= 15.5.31; 16.x requires >= 16.5.2.
  next: { fallback15: "15.5.31", modern: "16.5.2" },
  // React 19.2.x requires >= 19.2.3; 19.3.x requires >= 19.3.1.
  react: { fallback192: "19.2.3", modern: "19.3.1" },
  mcpSdk: "1.32.3",
} as const;

/** Strips range operators and prerelease suffixes: `^16.5.3` -> 16.5.3. */
function coerceVersion(range: string): number[] | null {
  const match = /^\s*[\^~>=]*\s*v?(\d+)\.(\d+)\.(\d+)/.exec(range);
  if (match === null) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Numeric triple comparison (-1, 0, 1). */
function compareVersion(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < 3; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/** Dependency sections audited (every entry of both is checked). */
interface PackageJsonLike {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly repository?: string | { readonly url?: string };
  /** Private apps never publish npm provenance — the repository-field warn
   * does not apply (Task 10D STEP 1.6 dogfood fix). */
  readonly private?: boolean;
}

const SQUAT_SET = new Set<string>(SQUAT_BLOCKLIST);

/**
 * Audits a parsed `package.json` and returns security findings (squat names
 * and unsafe version floors are `error`; a missing `repository` is `warn`).
 */
export function auditDependencies(packageJson: PackageJsonLike): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const entries: readonly [string, string][] = [
    ...Object.entries(packageJson.dependencies ?? {}),
    ...Object.entries(packageJson.devDependencies ?? {}),
  ];

  for (const [name] of entries) {
    const normalized = name.trim().toLowerCase();
    if (SQUAT_SET.has(normalized)) {
      findings.push({
        file: "package.json",
        fixHint:
          SQUAT_SUGGESTIONS[normalized as keyof typeof SQUAT_SUGGESTIONS] ?? "Remove the package.",
        line: 0,
        message: `dependency "${name}" is a known squat/impersonator package.`,
        ruleId: "orion/no-squat-dependency",
        severity: "error",
      });
    }
  }

  for (const [name, range] of entries) {
    const version = coerceVersion(range);
    if (version === null) {
      // workspace:*, catalog:, file:, git shas — not a registry semver floor.
      continue;
    }
    const [major = 0, minor = 0] = version;
    if (name === "next") {
      const floor = major === 15 ? FLOORS.next.fallback15 : FLOORS.next.modern;
      if (major >= 15 && compareVersion(version, coerceVersion(floor) as number[]) < 0) {
        findings.push({
          file: "package.json",
          fixHint: `Upgrade next to >= ${floor} (pnpm install next@${floor}).`,
          line: 0,
          message: `next ${range} is below the minimum safe floor ${floor}.`,
          ruleId: "orion/unsafe-dependency-floor",
          severity: "error",
        });
      }
    }
    if (name === "react") {
      const is192 = major === 19 && minor === 2;
      const floor = is192 ? FLOORS.react.fallback192 : FLOORS.react.modern;
      const applies = is192 || (major === 19 && minor >= 3);
      if (applies && compareVersion(version, coerceVersion(floor) as number[]) < 0) {
        findings.push({
          file: "package.json",
          fixHint: `Upgrade react to >= ${floor} (pnpm install react@${floor} react-dom@${floor}).`,
          line: 0,
          message: `react ${range} is below the minimum safe floor ${floor}.`,
          ruleId: "orion/unsafe-dependency-floor",
          severity: "error",
        });
      }
    }
    if (name === "@modelcontextprotocol/sdk") {
      if (compareVersion(version, coerceVersion(FLOORS.mcpSdk) as number[]) < 0) {
        findings.push({
          file: "package.json",
          fixHint: `Upgrade @modelcontextprotocol/sdk to >= ${FLOORS.mcpSdk}.`,
          line: 0,
          message: `@modelcontextprotocol/sdk ${range} is below the minimum safe floor ${FLOORS.mcpSdk}.`,
          ruleId: "orion/unsafe-dependency-floor",
          severity: "error",
        });
      }
    }
  }

  const repository = packageJson.repository;
  const repoUrl = typeof repository === "string" ? repository : repository?.url;
  if ((repoUrl === undefined || repoUrl === "") && packageJson.private !== true) {
    findings.push({
      file: "package.json",
      fixHint: 'Add a "repository" field so provenance checks can resolve the source.',
      line: 0,
      message: "package.json has no repository field (provenance cannot be verified).",
      ruleId: "orion/missing-repository-field",
      severity: "warn",
    });
  }

  return findings;
}
