import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OrionError } from "@orionstack/core";
import { verifyMcpLockfile } from "@orionstack/next";
import type { OrionToolDescriptor } from "@orionstack/next";
import { extractFeatureToolDescriptors } from "@orionstack/compiler";
import type { SecurityFinding } from "./types";

/**
 * MCP lockfile integrity stage: proves the live `src/features/<id>/mcp.ts`
 * descriptor sets still match the SHA-256 digests pinned in
 * `.orion/mcp-lock.json` — the reviewed-tool-surface contract.
 */

export interface McpIntegrityResult {
  readonly findings: readonly SecurityFinding[];
  readonly toolCount: number;
}

/**
 * Verifies `.orion/mcp-lock.json` against the live feature descriptors.
 *
 * - No `src/features` dir → pass (nothing to verify).
 * - Features exist but no lockfile → `error` finding with the sync fix.
 * - Lockfile present → live descriptors must verify (`MCP_LOCK_MISMATCH`
 *   surfaces as an error finding; extraction failure re-throws as-is).
 */
export async function verifyMcpLockIntegrity(projectRoot: string): Promise<McpIntegrityResult> {
  const featuresDir = join(projectRoot, "src", "features");
  if (!existsSync(featuresDir)) {
    return { findings: [], toolCount: 0 };
  }

  const lockPath = join(projectRoot, ".orion", "mcp-lock.json");
  if (!existsSync(lockPath)) {
    return {
      findings: [
        {
          file: ".orion/mcp-lock.json",
          fixHint: "Run `orion sync` to pin the reviewed descriptor digests.",
          line: 0,
          message:
            "features exist but .orion/mcp-lock.json is missing — the MCP tool surface is unreviewed.",
          ruleId: "orion/mcp-lock-missing",
          severity: "error",
        },
      ],
      toolCount: 0,
    };
  }

  let live: { feature: string; descriptors: OrionToolDescriptor[] }[];
  try {
    live = await extractFeatureToolDescriptors(projectRoot);
  } catch (error) {
    if (error instanceof OrionError) {
      throw error;
    }
    throw new OrionError(`MCP descriptor extraction failed in "${projectRoot}".`, {
      cause: error,
      code: "MANIFEST_CORRUPT",
    });
  }

  const liveDescriptors = live.flatMap((entry) => entry.descriptors);
  let lock: Record<string, string>;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8")) as Record<string, string>;
  } catch (cause) {
    throw new OrionError(".orion/mcp-lock.json is not valid JSON.", {
      cause,
      code: "MANIFEST_CORRUPT",
      fixCommand: "orion sync",
    });
  }

  try {
    verifyMcpLockfile(liveDescriptors, lock);
  } catch (error) {
    return {
      findings: [
        {
          file: ".orion/mcp-lock.json",
          fixHint: "Run `orion sync` to repin digests ONLY after reviewing the descriptor diff.",
          line: 0,
          message:
            error instanceof Error
              ? `live MCP descriptors do not match the pinned lockfile: ${error.message}`
              : "live MCP descriptors do not match the pinned lockfile.",
          ruleId: "orion/mcp-lock-mismatch",
          severity: "error",
        },
      ],
      toolCount: liveDescriptors.length,
    };
  }

  return { findings: [], toolCount: liveDescriptors.length };
}
