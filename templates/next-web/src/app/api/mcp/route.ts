import { withOrionMcpAuth, verifyMcpLockfile } from "@orionstack/next";
import { createMcpHandler } from "mcp-handler";
import mcpLock from "../../../../.orion/mcp-lock.json";
import {
  mcpToolDescriptors,
  registerGeneratedMcpTools,
} from "../../../../.orion/generated/mcp-registry";
import { env } from "@/env";
import type { OrionSessionDto } from "@orionstack/core";
import { verifyMcpBearerToken } from "@/lib/mcp/verify-token";

/**
 * MCP Streamable HTTP endpoint (`2025-11-25` semantics).
 *
 * Startup gate: the registered tool descriptors are verified against the
 * pinned SHA-256 digests in `.orion/mcp-lock.json` (statically imported, so
 * the reviewed lock compiles into the server bundle). Any descriptor drift,
 * missing pin, or poisoned entry throws `MCP_LOCK_MISMATCH` and the module
 * never serves.
 *
 * The tool surface comes from `.orion/generated/mcp-registry.ts` (written by
 * `orion sync`), so `orion g feature` + `orion sync` add tools with zero
 * hand-edited route code.
 *
 * Transport: bearer-only (cookies get 401 + WWW-Authenticate), RFC 8707
 * audience enforced by `verifyMcpBearerToken`.
 */
verifyMcpLockfile(mcpToolDescriptors, mcpLock as Record<string, string>);

function createSessionMcpHandler(
  session: OrionSessionDto,
): (request: Request) => Promise<Response> {
  // mcp-handler 2.x is stateless streamable HTTP: the server factory runs
  // per request, so every tool call closes over the CURRENT verified session.
  return createMcpHandler((server) => {
    registerGeneratedMcpTools(server, session);
  });
}

async function handleMcp(request: Request, session: OrionSessionDto): Promise<Response> {
  return createSessionMcpHandler(session)(request);
}

const authorizedHandler = withOrionMcpAuth(handleMcp, {
  resourceUri: env.ORION_MCP_RESOURCE_URI,
  verifyBearerToken: verifyMcpBearerToken,
});

export const DELETE = authorizedHandler;
export const GET = authorizedHandler;
export const POST = authorizedHandler;
