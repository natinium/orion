import { defineOrionClientPlugin, defineOrionPlugin } from "@orionstack/core";
import type { OrionSessionDto } from "@orionstack/core";

/**
 * Ten strongly-typed Orion plugins, each contributing non-trivial typed
 * objects across `schema`, `api`, `mcp`, `catalog`, and `client` buckets.
 *
 * This file is the load-bearing wall of the declaration stress fixture:
 * `tsc --declaration --emitDeclarationOnly` over this module must emit with
 * zero TS2590 (serialization limits), zero TS4023 (unnameable types), and
 * zero `.pnpm/` path bleed in the emitted `.d.ts` files.
 *
 * Client-facing stubs consume their parameters via `void` expressions to
 * stay honest under `noUnusedParameters` without any real behavior.
 */

// 1. auth -------------------------------------------------------------------

export const authPlugin = defineOrionPlugin({
  id: "auth",
  version: "0.1.0",
  env: [
    { name: "ORION_AUTH_SECRET", required: true, description: "Session signing secret." },
    { name: "ORION_AUTH_URL", required: true, description: "Base URL of the auth handler." },
  ],
  schema: {
    user: { table: "orion_user", unique: ["email"] },
    session: { table: "orion_session", references: ["orion_user.id"] },
  },
  api: {
    auth: {
      getSession: { method: "GET", path: "/api/auth/get-session" },
      signInEmail: { method: "POST", path: "/api/auth/sign-in/email" },
      signOut: { method: "POST", path: "/api/auth/sign-out" },
    },
  },
  mcp: {
    tools: [{ name: "auth_list_users", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "auth-sign-in", surface: "dialog" }],
  },
  client: {
    auth: {
      getSession: (headers: Headers): Promise<OrionSessionDto | null> => {
        if (headers.get("authorization") === null) {
          return Promise.resolve(null);
        }
        return Promise.resolve(null);
      },
      signOut: (): Promise<{ ok: boolean }> => Promise.resolve({ ok: true }),
    },
  },
});

// 2. orgs -------------------------------------------------------------------

export const orgsPlugin = defineOrionPlugin({
  id: "orgs",
  version: "0.1.0",
  schema: {
    invitation: { table: "orion_invitation", references: ["orion_organization.id"] },
    member: { table: "orion_member", references: ["orion_organization.id", "orion_user.id"] },
    organization: { table: "orion_organization", unique: ["slug"] },
  },
  api: {
    orgs: {
      create: { method: "POST", path: "/api/orgs/create" },
      invite: { method: "POST", path: "/api/orgs/invite" },
      removeMember: { method: "DELETE", path: "/api/orgs/members/:id" },
    },
  },
  mcp: {
    tools: [{ name: "orgs_list", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "orgs-switcher", surface: "popover" }],
  },
  client: {
    orgs: {
      create: (input: { name: string; slug: string }): Promise<{ id: string }> =>
        Promise.resolve({ id: `org_${input.slug}` }),
      invite: (input: { email: string; role: string }): Promise<{ ok: boolean }> =>
        Promise.resolve({ ok: input.email.length > 0 }),
    },
  },
});

// 3. ai ---------------------------------------------------------------------

export const aiPlugin = defineOrionPlugin({
  id: "ai",
  version: "0.1.0",
  env: [{ name: "ORION_AI_MODEL", required: false, description: "Default chat model id." }],
  schema: {
    message: { table: "orion_ai_message", references: ["orion_ai_thread.id"] },
    thread: { table: "orion_ai_thread" },
  },
  api: {
    ai: {
      chat: { method: "POST", path: "/api/ai/chat" },
      stream: { method: "POST", path: "/api/ai/stream" },
    },
  },
  mcp: {
    tools: [{ name: "ai_summarize", readOnly: true }],
  },
  catalog: {
    cards: [{ id: "ai-response", surface: "stream" }],
  },
  client: {
    ai: {
      chat: (messages: readonly string[]): Promise<{ text: string }> =>
        Promise.resolve({ text: messages.join(" ") }),
    },
  },
});

// 4. mcp --------------------------------------------------------------------

export const mcpPlugin = defineOrionPlugin({
  id: "mcp",
  version: "0.1.0",
  schema: {
    toolRegistry: { table: "orion_mcp_tool", unique: ["name"] },
  },
  api: {
    mcp: {
      inspectTool: { method: "GET", path: "/api/mcp/tools/:name" },
      listTools: { method: "GET", path: "/api/mcp/tools" },
    },
  },
  mcp: {
    server: {
      audience: "orion-stress-app",
      specVersion: "2025-11-25",
      transport: "streamable-http",
    },
  },
  client: {
    mcp: {
      listTools: (): Promise<string[]> => Promise.resolve([]),
    },
  },
});

// 5. storage ----------------------------------------------------------------

export const storagePlugin = defineOrionPlugin({
  id: "storage",
  version: "0.1.0",
  env: [{ name: "ORION_STORAGE_BUCKET", required: true, description: "Blob bucket name." }],
  schema: {
    blob: { table: "orion_blob", unique: ["key"] },
  },
  api: {
    storage: {
      getSignedUrl: { method: "GET", path: "/api/storage/sign/:key" },
      upload: { method: "POST", path: "/api/storage/upload" },
    },
  },
  mcp: {
    tools: [{ name: "storage_list_blobs", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "storage-library", surface: "page" }],
  },
  client: {
    storage: {
      getSignedUrl: (key: string): Promise<string> =>
        Promise.resolve(`https://example.test/${key}`),
    },
  },
});

// 6. billing ----------------------------------------------------------------

export const billingPlugin = defineOrionPlugin({
  id: "billing",
  version: "0.1.0",
  schema: {
    plan: { table: "orion_plan", unique: ["slug"] },
    subscription: { table: "orion_subscription", references: ["orion_plan.id", "orion_user.id"] },
  },
  api: {
    billing: {
      createCheckout: { method: "POST", path: "/api/billing/checkout" },
      listPlans: { method: "GET", path: "/api/billing/plans" },
    },
  },
  mcp: {
    tools: [{ name: "billing_summarize", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "billing-pricing", surface: "page" }],
  },
  client: {
    billing: {
      createCheckout: (planId: string): Promise<{ url: string }> =>
        Promise.resolve({ url: `https://checkout.example.test/${planId}` }),
    },
  },
});

// 7. email ------------------------------------------------------------------

export const emailPlugin = defineOrionPlugin({
  id: "email",
  version: "0.1.0",
  env: [{ name: "ORION_EMAIL_FROM", required: true, description: "Default sender address." }],
  schema: {
    template: { table: "orion_email_template", unique: ["slug"] },
  },
  api: {
    email: {
      preview: { method: "GET", path: "/api/email/preview/:slug" },
      send: { method: "POST", path: "/api/email/send" },
    },
  },
  mcp: {
    tools: [{ name: "email_preview", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "email-templates", surface: "page" }],
  },
  client: {
    email: {
      send: (input: { template: string; to: string }): Promise<{ id: string }> =>
        Promise.resolve({ id: `mail_${input.to}` }),
    },
  },
});

// 8. jobs -------------------------------------------------------------------

export const jobsPlugin = defineOrionPlugin({
  id: "jobs",
  version: "0.1.0",
  schema: {
    jobRun: { table: "orion_job_run", references: ["orion_user.id"] },
  },
  api: {
    jobs: {
      enqueue: { method: "POST", path: "/api/jobs/enqueue" },
      listRuns: { method: "GET", path: "/api/jobs/runs" },
    },
  },
  mcp: {
    tools: [{ name: "jobs_status", readOnly: true }],
  },
  client: {
    jobs: {
      enqueue: (payload: Record<string, unknown>): Promise<{ runId: string }> =>
        Promise.resolve({ runId: `run_${Object.keys(payload).length}` }),
    },
  },
});

// 9. analytics --------------------------------------------------------------

export const analyticsPlugin = defineOrionPlugin({
  id: "analytics",
  version: "0.1.0",
  schema: {
    event: { table: "orion_analytics_event", references: ["orion_user.id"] },
  },
  api: {
    analytics: {
      dashboard: { method: "GET", path: "/api/analytics/dashboard" },
      track: { method: "POST", path: "/api/analytics/track" },
    },
  },
  mcp: {
    tools: [{ name: "analytics_overview", readOnly: true }],
  },
  catalog: {
    pages: [{ id: "analytics-dashboard", surface: "page" }],
  },
  client: {
    analytics: {
      track: (name: string, properties: Record<string, unknown>): Promise<boolean> =>
        Promise.resolve(name.length > 0 && Object.keys(properties).length >= 0),
    },
  },
});

// 10. audit -----------------------------------------------------------------

export const auditPlugin = defineOrionPlugin({
  id: "audit",
  version: "0.1.0",
  schema: {
    auditLog: { table: "orion_audit_log", references: ["orion_user.id"] },
  },
  api: {
    audit: {
      export: { method: "GET", path: "/api/audit/export" },
      query: { method: "POST", path: "/api/audit/query" },
    },
  },
  mcp: {
    tools: [{ name: "audit_tail", readOnly: true }],
  },
  client: {
    audit: {
      query: (filter: { actorId?: string; limit: number }): Promise<{ entries: string[] }> =>
        Promise.resolve({ entries: Array.from({ length: filter.limit }, () => "entry") }),
    },
  },
  onSync: (context) => {
    context.log("audit: no-op sync for stress fixture");
  },
});

// ---------------------------------------------------------------------------
// Paired client plugins — phantom-linked to their server counterparts.
// ---------------------------------------------------------------------------

export const authClientPlugin = defineOrionClientPlugin({
  id: "auth-client",
  version: "0.1.0",
  $InferServerPlugin: authPlugin,
});

export const orgsClientPlugin = defineOrionClientPlugin({
  id: "orgs-client",
  version: "0.1.0",
  $InferServerPlugin: orgsPlugin,
});

export const aiClientPlugin = defineOrionClientPlugin({
  id: "ai-client",
  version: "0.1.0",
  $InferServerPlugin: aiPlugin,
});

export const mcpClientPlugin = defineOrionClientPlugin({
  id: "mcp-client",
  version: "0.1.0",
  $InferServerPlugin: mcpPlugin,
});

export const storageClientPlugin = defineOrionClientPlugin({
  id: "storage-client",
  version: "0.1.0",
  $InferServerPlugin: storagePlugin,
});

export const billingClientPlugin = defineOrionClientPlugin({
  id: "billing-client",
  version: "0.1.0",
  $InferServerPlugin: billingPlugin,
});

export const emailClientPlugin = defineOrionClientPlugin({
  id: "email-client",
  version: "0.1.0",
  $InferServerPlugin: emailPlugin,
});

export const jobsClientPlugin = defineOrionClientPlugin({
  id: "jobs-client",
  version: "0.1.0",
  $InferServerPlugin: jobsPlugin,
});

export const analyticsClientPlugin = defineOrionClientPlugin({
  id: "analytics-client",
  version: "0.1.0",
  $InferServerPlugin: analyticsPlugin,
});

export const auditClientPlugin = defineOrionClientPlugin({
  id: "audit-client",
  version: "0.1.0",
  $InferServerPlugin: auditPlugin,
});
