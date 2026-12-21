import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createOrionClient,
  defineOrionClientPlugin,
  defineOrionConfig,
  defineOrionPlugin,
} from "../index";
import type {
  InferOrionTypes,
  IsAny,
  MergePluginBucket,
  OrionClientPlugin,
  OrionPlugin,
  SafeObj,
  UnionToIntersection,
} from "../index";

// ---------------------------------------------------------------------------
// Small deterministic plugin set for exact merge assertions.
// Object literals are intentionally NOT `as const`: inference widens string
// literals in object leaves, while arrow-return literals stay precise.
//
// All type assertions use the explicit `expectTypeOf<T>()` generic form:
// `$Infer` payloads are phantoms (`undefined` at runtime), so subjects must
// never be evaluated as runtime values.
// ---------------------------------------------------------------------------

const authPlugin = defineOrionPlugin({
  id: "auth",
  version: "0.1.0",
  api: { auth: { signIn: { method: "POST", path: "/api/auth/sign-in" } } },
  schema: { user: { table: "orion_user" } },
  client: { auth: { whoami: () => "auth-user" } },
});

const billingPlugin = defineOrionPlugin({
  id: "billing",
  version: "0.1.0",
  api: { billing: { checkout: { method: "POST", path: "/api/billing/checkout" } } },
  mcp: { tools: [{ name: "billing_summarize", readOnly: true }] },
});

const mcpPlugin = defineOrionPlugin({
  id: "mcp",
  version: "0.1.0",
  mcp: { server: { specVersion: "2025-11-25", transport: "streamable-http" } },
});

const config = defineOrionConfig({
  app: { name: "Type Test App", slug: "type-test-app" },
  framework: "next",
  db: "libsql",
  deploy: "vercel",
  plugins: [authPlugin, billingPlugin, mcpPlugin],
});

describe("defineOrionConfig inference", () => {
  it("merges api buckets across plugins without collapsing", () => {
    expectTypeOf<typeof config.$Infer.api>().toEqualTypeOf<{
      auth: { signIn: { method: string; path: string } };
      billing: { checkout: { method: string; path: string } };
    }>();
  });

  it("merges schema, mcp, and catalog buckets in isolation", () => {
    expectTypeOf<typeof config.$Infer.schema>().toEqualTypeOf<{ user: { table: string } }>();
    expectTypeOf<typeof config.$Infer.mcp>().toEqualTypeOf<{
      server: { specVersion: string; transport: string };
      tools: { name: string; readOnly: boolean }[];
    }>();
    expectTypeOf<typeof config.$Infer.client>().toEqualTypeOf<{
      auth: { whoami: () => "auth-user" };
    }>();
    expectTypeOf<typeof config.$Infer.catalog>().toEqualTypeOf<{}>();
  });

  it("keeps buckets free of any and never poisoning", () => {
    expectTypeOf<IsAny<typeof config.$Infer.api>>().toEqualTypeOf<false>();
    expectTypeOf<IsAny<typeof config.$Infer.mcp>>().toEqualTypeOf<false>();
    expectTypeOf<IsAny<typeof config.$Infer.client>>().toEqualTypeOf<false>();
  });

  it("exposes the typed plugin tuple on the config value", () => {
    expectTypeOf<typeof config.plugins>().toEqualTypeOf<
      readonly [typeof authPlugin, typeof billingPlugin, typeof mcpPlugin]
    >();
  });
});

describe("defineOrionPlugin runtime", () => {
  it("keeps $Infer phantom (undefined) at runtime", () => {
    expect(authPlugin.$Infer).toBeUndefined();
    expect("$Infer" in config).toBe(true);
    expect(config.$Infer).toBeUndefined();
  });

  it("preserves id, version, and hook payloads", () => {
    expect(authPlugin.id).toBe("auth");
    expect(authPlugin.version).toBe("0.1.0");
    expect(authPlugin.api).toEqual({
      auth: { signIn: { method: "POST", path: "/api/auth/sign-in" } },
    });
    expect(config.app.slug).toBe("type-test-app");
    expect(config.plugins).toHaveLength(3);
  });
});

describe("inference guards", () => {
  it("degrades any-typed plugin buckets to empty objects", () => {
    // JSON.parse returns `any` without ever writing the `any` keyword.
    const poisonApi = JSON.parse('{"wipe": true}');
    const poisonPlugin = defineOrionPlugin({
      id: "poison",
      version: "0.1.0",
      api: poisonApi,
    });
    const poisonedConfig = defineOrionConfig({
      app: { name: "Poisoned App", slug: "poisoned-app" },
      framework: "next",
      db: "libsql",
      deploy: "vercel",
      plugins: [authPlugin, poisonPlugin, billingPlugin],
    });
    expectTypeOf<typeof poisonedConfig.$Infer.api>().toEqualTypeOf<{
      auth: { signIn: { method: string; path: string } };
      billing: { checkout: { method: string; path: string } };
    }>();
    expectTypeOf<IsAny<typeof poisonApi>>().toEqualTypeOf<true>();
  });

  it("proves SafeObj, IsAny, and UnionToIntersection semantics", () => {
    expectTypeOf<SafeObj<any>>().toEqualTypeOf<{}>();
    expectTypeOf<SafeObj<{ a: 1 }>>().toEqualTypeOf<{ a: 1 }>();
    expectTypeOf<SafeObj<string>>().toEqualTypeOf<{}>();
    expectTypeOf<IsAny<any>>().toEqualTypeOf<true>();
    expectTypeOf<IsAny<string>>().toEqualTypeOf<false>();
    expectTypeOf<IsAny<unknown>>().toEqualTypeOf<false>();
    expectTypeOf<UnionToIntersection<{ a: 1 } | { b: 2 }>>().toEqualTypeOf<{ a: 1 } & { b: 2 }>();
  });

  it("stops merging cleanly at the bounded depth and degrades widened arrays", () => {
    type TwoPlugins = readonly [typeof authPlugin, typeof billingPlugin];
    expectTypeOf<MergePluginBucket<TwoPlugins, "api">>().toEqualTypeOf<{
      auth: { signIn: { method: string; path: string } };
      billing: { checkout: { method: string; path: string } };
    }>();
    expectTypeOf<MergePluginBucket<readonly OrionPlugin[], "api">>().toEqualTypeOf<{}>();
  });

  it("degrades a widened (non-tuple) plugin array to empty buckets", () => {
    const widened: readonly OrionPlugin[] = [authPlugin, billingPlugin];
    const widenedConfig = defineOrionConfig({
      app: { name: "Widened App", slug: "widened-app" },
      framework: "next",
      db: "libsql",
      deploy: "vercel",
      plugins: widened,
    });
    expectTypeOf<typeof widenedConfig.$Infer.api>().toEqualTypeOf<{}>();
  });
});

// ---------------------------------------------------------------------------
// Client covariance across 10 paired plugins — every action keeps a DISTINCT
// signature, proving the client tuple never collapses under array inference.
// ---------------------------------------------------------------------------

const s1 = defineOrionPlugin({
  id: "auth",
  version: "0.1.0",
  client: { auth: { whoami: () => "auth-user" } },
});
const s2 = defineOrionPlugin({
  id: "orgs",
  version: "0.1.0",
  client: { orgs: { count: () => 42 } },
});
const s3 = defineOrionPlugin({ id: "ai", version: "0.1.0", client: { ai: { ready: () => true } } });
const s4 = defineOrionPlugin({
  id: "mcp",
  version: "0.1.0",
  client: { mcp: { toolCount: () => Promise.resolve(7) } },
});
const s5 = defineOrionPlugin({
  id: "storage",
  version: "0.1.0",
  client: { storage: { url: () => Promise.resolve("https://example.test/blob") } },
});
const s6 = defineOrionPlugin({
  id: "billing",
  version: "0.1.0",
  client: { billing: { paid: () => Promise.resolve(false) } },
});
const s7 = defineOrionPlugin({
  id: "email",
  version: "0.1.0",
  client: { email: { send: (input: { to: string }) => Promise.resolve(input.to) } },
});
const s8 = defineOrionPlugin({
  id: "jobs",
  version: "0.1.0",
  client: { jobs: { enqueue: () => Promise.resolve(undefined) } },
});
const s9 = defineOrionPlugin({
  id: "analytics",
  version: "0.1.0",
  client: { analytics: { recent: () => Promise.resolve<string[]>([]) } },
});
const s10 = defineOrionPlugin({
  id: "audit",
  version: "0.1.0",
  client: { audit: { status: () => ({ ok: true }) } },
});

const c1 = defineOrionClientPlugin({ id: "auth-client", version: "0.1.0", $InferServerPlugin: s1 });
const c2 = defineOrionClientPlugin({ id: "orgs-client", version: "0.1.0", $InferServerPlugin: s2 });
const c3 = defineOrionClientPlugin({ id: "ai-client", version: "0.1.0", $InferServerPlugin: s3 });
const c4 = defineOrionClientPlugin({ id: "mcp-client", version: "0.1.0", $InferServerPlugin: s4 });
const c5 = defineOrionClientPlugin({
  id: "storage-client",
  version: "0.1.0",
  $InferServerPlugin: s5,
});
const c6 = defineOrionClientPlugin({
  id: "billing-client",
  version: "0.1.0",
  $InferServerPlugin: s6,
});
const c7 = defineOrionClientPlugin({
  id: "email-client",
  version: "0.1.0",
  $InferServerPlugin: s7,
});
const c8 = defineOrionClientPlugin({ id: "jobs-client", version: "0.1.0", $InferServerPlugin: s8 });
const c9 = defineOrionClientPlugin({
  id: "analytics-client",
  version: "0.1.0",
  $InferServerPlugin: s9,
});
const c10 = defineOrionClientPlugin({
  id: "audit-client",
  version: "0.1.0",
  $InferServerPlugin: s10,
});

const client = createOrionClient([c1, c2, c3, c4, c5, c6, c7, c8, c9, c10]);

const stressPlugins = [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10] as const;
const stressConfig = defineOrionConfig({
  app: { name: "Stress App", slug: "stress-app" },
  framework: "next",
  db: "libsql",
  deploy: "vercel",
  plugins: stressPlugins,
});

describe("createOrionClient covariance", () => {
  it("preserves each action signature across 10 paired plugins", () => {
    expectTypeOf<typeof client.actions.auth.whoami>().toEqualTypeOf<() => "auth-user">();
    expectTypeOf<typeof client.actions.orgs.count>().toEqualTypeOf<() => 42>();
    expectTypeOf<typeof client.actions.ai.ready>().toEqualTypeOf<() => true>();
    expectTypeOf<typeof client.actions.mcp.toolCount>().toEqualTypeOf<() => Promise<number>>();
    expectTypeOf<typeof client.actions.storage.url>().toEqualTypeOf<() => Promise<string>>();
    expectTypeOf<typeof client.actions.billing.paid>().toEqualTypeOf<() => Promise<boolean>>();
    expectTypeOf<typeof client.actions.email.send>().toEqualTypeOf<
      (input: { to: string }) => Promise<string>
    >();
    expectTypeOf<typeof client.actions.jobs.enqueue>().toEqualTypeOf<() => Promise<undefined>>();
    expectTypeOf<typeof client.actions.analytics.recent>().toEqualTypeOf<() => Promise<string[]>>();
    expectTypeOf<typeof client.actions.audit.status>().toEqualTypeOf<() => { ok: boolean }>();
  });

  it("matches the server-side client bucket exactly (no drift)", () => {
    expectTypeOf<typeof client.$Infer.client>().toEqualTypeOf<
      InferOrionTypes<typeof stressPlugins>["client"]
    >();
    expectTypeOf<typeof client.actions>().toEqualTypeOf<
      InferOrionTypes<typeof stressPlugins>["client"]
    >();
  });

  it("keeps client plugins phantom-linked to their server plugins", () => {
    expectTypeOf(c1).toEqualTypeOf<OrionClientPlugin<typeof s1>>();
    expect(c1.$InferServerPlugin).toBeUndefined();
    expect(client.plugins).toHaveLength(10);
    expect(client.actions).toBeUndefined();
    expect(stressConfig.plugins).toBe(stressPlugins);
    expect(stressConfig.$Infer).toBeUndefined();
  });
});
