import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OrionError } from "@orionstack/core";
import type { SecurityFinding } from "./types";

/**
 * MCP lockfile integrity stage (v3).
 *
 * The v0.1 full-stack generator pinned per-feature descriptor digests and
 * verified them against live `src/features/<id>/mcp.ts` sources. The v3
 * UI-only POC ships no generated features, so the stage verifies lockfile
 * SHAPE only when a `.orion/mcp-lock.json` exists (archival v0.1 projects
 * keep a green `orion check`), and reports a clean pass when it does not.
 * Full descriptor re-verification returns with Phase 2.
 */

export interface McpIntegrityResult {
  readonly findings: readonly SecurityFinding[];
  readonly toolCount: number;
}

/** A well-formed lockfile entry: tool name → 64-hex SHA-256 digest. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Verifies `.orion/mcp-lock.json` structurally.
 *
 * - No lockfile → pass (nothing pinned; v3 apps ship none).
 * - Lockfile present → every entry must be `name → 64-hex digest`
 *   (`MANIFEST_CORRUPT` on unreadable JSON; `error` findings on malformed
 *   entries).
 */
export async function verifyMcpLockIntegrity(projectRoot: string): Promise<McpIntegrityResult> {
  const lockPath = join(projectRoot, ".orion", "mcp-lock.json");
  if (!existsSync(lockPath)) {
    return { findings: [], toolCount: 0 };
  }

  let lock: Record<string, unknown>;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8")) as Record<string, unknown>;
  } catch (cause) {
    throw new OrionError(".orion/mcp-lock.json is not valid JSON.", {
      cause,
      code: "MANIFEST_CORRUPT",
      fixCommand: "orion sync",
    });
  }

  const findings: SecurityFinding[] = [];
  const entries = Object.entries(lock ?? {});
  for (const [name, hash] of entries) {
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      typeof hash !== "string" ||
      !SHA256_HEX.test(hash)
    ) {
      findings.push({
        file: ".orion/mcp-lock.json",
        fixHint: "Regenerate the lockfile (orion sync) or remove the malformed entry.",
        line: 0,
        message: `.orion/mcp-lock.json entry "${name}" is not a 64-hex SHA-256 digest.`,
        ruleId: "orion/mcp-lock-malformed",
        severity: "error",
      });
    }
  }

  return {
    findings,
    toolCount: findings.length === 0 ? entries.length : 0,
  };
}
