import { EXIT_CODES, SQUAT_BLOCKLIST } from "../constants";
import type { SquatPackageName } from "../constants";
import { err, ok, OrionError } from "../errors";
import type { Result } from "../errors";

/** Actionable, squat-safe replacement guidance for every blocked package. */
export const SQUAT_SUGGESTIONS: Record<SquatPackageName, string> = {
  "@useautumn/autumn": "Use autumn-js instead of impersonator package @useautumn/autumn",
  autumn: "Use autumn-js instead of squat package autumn",
  "chapa-node": "Use the Chapa REST API instead of stub package chapa-node",
  chapa: "Use the Chapa REST API instead of stub package chapa",
  paystack: "Use a thin REST client instead of stale package paystack",
  useautumn: "Use autumn-js instead of impersonator package useautumn",
  wasp: "Use maintained @orionstack/* packages instead of abandoned package wasp",
};

/**
 * Guards a dependency name against Orion's squat blocklist before it can
 * reach a `package.json`, an install graph, or a generated application.
 *
 * Matching is exact (after trimming and lowercasing) so legitimate scoped or
 * suffixed packages keep installing while the known squats never do.
 */
export function checkBlockedPackageName(pkgName: string): Result<string> {
  const normalized = pkgName.trim().toLowerCase();
  const isBlocked = (SQUAT_BLOCKLIST as readonly string[]).includes(normalized);
  if (!isBlocked) {
    return ok(normalized);
  }
  return err(
    new OrionError(
      `Dependency "${normalized}" is blocked: known npm squat or impersonator package.`,
      {
        code: "DEPENDENCY_SQUAT_BLOCKED",
        details: { package: normalized },
        exitCode: EXIT_CODES.SECURITY_VIOLATION,
        fixCommand: SQUAT_SUGGESTIONS[normalized as SquatPackageName],
      },
    ),
  );
}
