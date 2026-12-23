"use client";

/**
 * Client boundary for `@orionstack/next`.
 *
 * Import client components from `@orionstack/next/client` — never from the
 * server entry — so bundlers do not pull `node:crypto` (MCP hashing) into the
 * client graph. The directive is preserved in the emitted `dist/client.mjs`.
 */
export { OrionHydrate, OrionQueryProvider } from "./query-client";
export type { OrionHydrateProps, OrionQueryProviderProps } from "./query-client";
export { createOrionQueryClient } from "./query";
