import { createOrionClient, defineOrionConfig } from "@orionstack/core";
import {
  aiClientPlugin,
  aiPlugin,
  analyticsClientPlugin,
  analyticsPlugin,
  auditClientPlugin,
  auditPlugin,
  authClientPlugin,
  authPlugin,
  billingClientPlugin,
  billingPlugin,
  emailClientPlugin,
  emailPlugin,
  jobsClientPlugin,
  jobsPlugin,
  mcpClientPlugin,
  mcpPlugin,
  orgsClientPlugin,
  orgsPlugin,
  storageClientPlugin,
  storagePlugin,
} from "./plugins";

/**
 * Declaration stress fixture entry point.
 *
 * Compiles a full 10-plugin Orion config plus a 10-plugin paired client, and
 * exports typed consumer helpers that reach into every `$Infer` bucket. The
 * whole module must survive `tsc --declaration --emitDeclarationOnly` with:
 * - zero TS2590 (union too complex to represent),
 * - zero TS4023 (declaration cannot be named without a reference),
 * - zero `.pnpm/` path bleed inside `dist-types/`.
 */
export const stressConfig = defineOrionConfig({
  app: { name: "Orion Plugin Stress App", slug: "plugin-stress-app" },
  framework: "next",
  db: "libsql",
  deploy: "vercel",
  plugins: [
    authPlugin,
    orgsPlugin,
    aiPlugin,
    mcpPlugin,
    storagePlugin,
    billingPlugin,
    emailPlugin,
    jobsPlugin,
    analyticsPlugin,
    auditPlugin,
  ],
});

export const stressClient = createOrionClient([
  authClientPlugin,
  orgsClientPlugin,
  aiClientPlugin,
  mcpClientPlugin,
  storageClientPlugin,
  billingClientPlugin,
  emailClientPlugin,
  jobsClientPlugin,
  analyticsClientPlugin,
  auditClientPlugin,
]);

/** Merged API surface across all 10 plugins. */
export function stressApi(config: typeof stressConfig) {
  return config.$Infer.api;
}

/** Merged schema (table contract) surface across all 10 plugins. */
export function stressSchema(config: typeof stressConfig) {
  return config.$Infer.schema;
}

/** Merged MCP surface across all 10 plugins. */
export function stressMcp(config: typeof stressConfig) {
  return config.$Infer.mcp;
}

/** Merged UI catalog surface across all 10 plugins. */
export function stressCatalog(config: typeof stressConfig) {
  return config.$Infer.catalog;
}

/** Merged client-facing actions across all 10 paired client plugins. */
export function stressClientActions(client: typeof stressClient) {
  return client.actions;
}

export type StressApi = ReturnType<typeof stressApi>;
export type StressSchema = ReturnType<typeof stressSchema>;
export type StressMcp = ReturnType<typeof stressMcp>;
export type StressCatalog = ReturnType<typeof stressCatalog>;
export type StressClientActions = ReturnType<typeof stressClientActions>;
