import {
  defineOrionConfig,
  defineOrionPlugin,
  ORION_MCP_SPEC_VERSION,
} from "@orionstack/core";

/**
 * Orion application config for the reference template.
 *
 * Mirrors the manifest (`orion.json`): ten declared plugins, libsql, Next.js,
 * Vercel-first. Each plugin contributes non-trivial `$Infer` buckets so the
 * generated app gets real compile-time inference, not a widened array.
 */

const authPlugin = defineOrionPlugin({
  id: "auth",
  version: "1.0.0",
  env: [
    { name: "BETTER_AUTH_SECRET", required: true },
    { name: "NEXT_PUBLIC_APP_URL", required: false },
  ],
  schema: { sessionTtlDays: 30 },
  api: { sessionEndpoints: ["sign-in", "sign-up", "sign-out"] },
});

const orgsPlugin = defineOrionPlugin({
  id: "orgs",
  version: "1.0.0",
  schema: { maxOrganizationsPerUser: 100 },
  api: { orgEndpoints: ["create", "invite", "set-active"] },
});

const aiPlugin = defineOrionPlugin({
  id: "ai",
  version: "1.0.0",
  env: [{ name: "OPENAI_API_KEY", required: false }],
  schema: { offlineMockStream: true },
  catalog: { components: ["MetricCard", "DataTable"] },
  api: { chatEndpoint: "/api/ai/chat" },
});

const mcpPlugin = defineOrionPlugin({
  id: "mcp",
  version: "1.0.0",
  schema: { specVersion: ORION_MCP_SPEC_VERSION },
  mcp: { tools: ["list_todos", "create_todo", "toggle_todo"] },
  api: { endpoint: "/api/mcp" },
});

const storagePlugin = defineOrionPlugin({
  id: "storage",
  version: "1.0.0",
  schema: { driver: "libsql" },
});

const billingPlugin = defineOrionPlugin({
  id: "billing",
  version: "1.0.0",
  schema: { provider: "stripe" },
});

const emailPlugin = defineOrionPlugin({
  id: "email",
  version: "1.0.0",
  schema: { transactionalOnly: true },
});

const jobsPlugin = defineOrionPlugin({
  id: "jobs",
  version: "1.0.0",
  schema: { queue: "inline" },
});

const analyticsPlugin = defineOrionPlugin({
  id: "analytics",
  version: "1.0.0",
  schema: { dataset: "app-events" },
});

const auditPlugin = defineOrionPlugin({
  id: "audit",
  version: "1.0.0",
  schema: { retentionDays: 365 },
  onSync: ({ log, manifestPath }) => {
    log(`audit plugin synced for manifest ${manifestPath}`);
  },
});

const plugins = [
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
] as const;

export const orionConfig = defineOrionConfig({
  app: { name: "Orion Reference", slug: "next-web" },
  db: "libsql",
  deploy: "vercel",
  framework: "next",
  plugins,
});

export type OrionTemplateConfig = typeof orionConfig;

/** Compile-time proof: the merged schema bucket stays a flat, non-widened object. */
export type TemplateInferredSchema = OrionTemplateConfig["$Infer"]["schema"];
export type TemplateInferredMcp = OrionTemplateConfig["$Infer"]["mcp"];

export default orionConfig;
