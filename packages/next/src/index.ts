/**
 * @orionstack/next — runtime helpers for Orion-generated Next.js applications.
 *
 * Three responsibilities, all thin enough to eject:
 * 1. Request-isolated TanStack Query hydration (`getServerQueryClient`,
 *    `<OrionHydrate>`, `<OrionQueryProvider>`).
 * 2. A DAL session guard implementing the core `AuthSessionContract` that
 *    NEVER converts infrastructure failures into `null` — a database outage
 *    can never masquerade as "signed out".
 * 3. `2025-11-25` MCP bearer auth with RFC 8707 audience enforcement and
 *    deterministic tool-descriptor lockfile pinning (`.orion/mcp-lock.json`).
 *
 * Server/shared entry. Client components must import from
 * `@orionstack/next/client` so the `"use client"` boundary stays intact.
 */
export { createDalSessionGuard } from "./auth-dal";
export type { DalSessionResolver } from "./auth-dal";
export { computeToolDescriptorHash, verifyMcpLockfile, withOrionMcpAuth } from "./mcp";
export type {
  McpLockfile,
  OrionMcpAuthOptions,
  OrionToolDescriptor,
} from "./mcp";
export {
  createOrionQueryClient,
  dehydrateOrionQueryClient,
  getServerQueryClient,
} from "./query";
