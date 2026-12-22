import { ORION_MCP_SPEC_VERSION } from "@orionstack/core";
import { mcpToolDescriptors } from "../../../../.orion/generated/mcp-registry";

/**
 * MCP discovery document (`/.well-known/mcp.json`, spec `2025-11-25`).
 * Clients learn the endpoint, transport, auth requirements and the pinned
 * tool list here before hitting `/api/mcp`.
 */
export function GET(): Response {
  return Response.json(
    {
      auth: {
        bearer: {
          audience: "/api/mcp",
          scheme: "Bearer",
          spec: "RFC 8707 resource indicators enforced",
        },
        cookies: "not-accepted",
        discovery: "/.well-known/mcp.json",
      },
      endpoint: "/api/mcp",
      mcpVersion: ORION_MCP_SPEC_VERSION,
      server: {
        description: "Orion reference MCP surface (all synced features)",
        name: "orion-next-web",
        version: "0.1.0",
      },
      tools: mcpToolDescriptors.map((tool) => ({
        description: tool.description,
        inputSchema: tool.inputSchemaJson,
        name: tool.name,
      })),
      transport: "streamable-http",
    },
    {
      headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=60" },
    },
  );
}
