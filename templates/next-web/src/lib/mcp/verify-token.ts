import "server-only";

import { OrionError, type OrionSessionDto } from "@orionstack/core";
import { authDal } from "@/lib/auth";
import { env } from "@/env";

/**
 * Bearer verifier handed to `withOrionMcpAuth` for the `/api/mcp` surface.
 *
 * Semantics (2025-11-25 + RFC 8707):
 * - `expectedAudience` must equal the configured resource URI; a verifier
 *   called with any other audience throws `MCP_AUDIENCE_REJECTED` (surfaced
 *   by the wrapper as a 401).
 * - `null` means "unknown / expired / revoked token" → generic 401.
 * - Session cookie credentials are irrelevant here: only the `Authorization`
 *   header (Better Auth bearer plugin) can mint a session on this surface.
 */
export async function verifyMcpBearerToken(
  token: string,
  expectedAudience: string,
): Promise<OrionSessionDto | null> {
  if (expectedAudience !== env.ORION_MCP_RESOURCE_URI) {
    throw new OrionError(
      `MCP token audience rejected: expected "${env.ORION_MCP_RESOURCE_URI}", got "${expectedAudience}".`,
      {
        code: "MCP_AUDIENCE_REJECTED",
        details: {
          expectedAudience: env.ORION_MCP_RESOURCE_URI,
          receivedAudience: expectedAudience,
          spec: "RFC 8707 resource indicators are enforced on this MCP surface.",
        },
      },
    );
  }

  const headers = new Headers({ authorization: `Bearer ${token}` });
  const result = await authDal.getSession(headers);
  if (!result.ok) {
    // The bearer token maps to a session lookup; a resolver infrastructure
    // failure must propagate so the wrapper answers 500, never a fake 401.
    throw result.error;
  }
  return result.data;
}
