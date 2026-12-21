# ORION — Master Technical System Design & Specifications

**Version:** `1.0 (Master Architecture)` · **Baseline:** December 19, 2026  
**Target Node:** `^22.12.0 || ^24.0.0 || >=26.0.0` · **TypeScript:** `7.1.2` (`tsgolint v7` aligned)

---

## 1. System Topology & Layered Package Architecture

Orion itself is a `pnpm` + Turborepo monorepo strictly structured around **dependency inversion**: core contracts depend on zero heavy runtime libraries, compilers run in-memory over a virtual filesystem, and the CLI/TUI/MCP surfaces are thin clients over one headless Node ESM kernel.

```text
                       EXTERNAL CONSUMERS
  ┌─────────────────┐  ┌──────────────────┐  ┌───────────────────────┐
  │ Human Terminal  │  │ External Agents  │  │ Prod App / Orion Cloud│
  │ (Pure-JS Ink UI)│  │ (Claude/Codex/   │  │ (/api/mcp 2025-11-25, │
  │                 │  │  OpenCode --json)│  │  Guard CI, Approvals) │
  └────────┬────────┘  └────────┬─────────┘  └──────────┬────────────┘
           │                    │                       │
           ▼                    ▼                       ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │                   @orionstack/cli (tsdown ESM)                   │
  │   bin: `orion` / `create-orion` · stdout(JSON) / stderr(UI)      │
  └───────────────────────────────┬──────────────────────────────────┘
                                  │
           ┌──────────────────────┼──────────────────────┐
           ▼                      ▼                      ▼
  ┌─────────────────┐   ┌──────────────────┐   ┌─────────────────────┐
  │@orionstack/     │   │@orionstack/      │   │@orionstack/         │
  │harness          │   │compiler          │   │security             │
  │• Headless Kernel│   │• memfs VFS       │   │• oxlint/ast-grep    │
  │• Ink / mini TUI │   │• ts-morph /      │   │• Flight & Bypass    │
  │• Worktrees/Refs │   │  postcss         │   │  Probes             │
  │• 19-Harness Det.│   │• shadcn Guardrail│   │• 12-Case IDOR Suite │
  └────────┬────────┘   │• drizzle-kit diff│   │• MCP Hash Pinning   │
           │            └────────┬─────────┘   └──────────┬──────────┘
           │                     │                        │
           ▼                     ▼                        ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │           @orionstack/ai  &  @orionstack/registry                │
  │ • DecisionModelV4 (Native / LangModel / Mock) · HarnessV1        │
  │ • Code-Mode Sandbox (QuickJS / CF Isolate) · json-render Catalog │
  │ • defineCapability (Zod v4) · MiniSearch · Base62 Presets (<53b) │
  └───────────────────────────────┬──────────────────────────────────┘
                                  │
                                  ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │            @orionstack/core (ZERO HEAVY DEPENDENCIES)            │
  │ • OrionConfig · OrionPlugin · $Infer · OrionBlueprint · Adapters │
  │ • ServiceConnector · BillingAdapter · Error Codes · Constants    │
  └──────────────────────────────────────────────────────────────────┘
```

### Runtime Package Boundary in Generated Apps (Zero Lock-In Guarantee)

Generated user applications import **only ultra-thin glue** (`@orionstack/next` or `@orionstack/start`, < 400 LOC total) and standard upstream libraries (`next`, `drizzle-orm`, `better-auth`, `@orion/rpc`, `@tanstack/*`, `ai`, `@json-render/*`). Running `orion eject` inlines those thin helpers into `src/lib/orion/` and removes all `@orionstack/*` dependencies cleanly.

---

## 2. The `$Infer` Type System & Plugin Engine (`@orionstack/core`)

Learned directly from Better Auth’s verified `TS2590` (`#3408`), `V8 stack overflow` (`#8781`), `TS4023` declaration-emit bleed (`#5666`), and client-variance collapse (`#10515`) issues:

### 2.1 Structural Rules Enforced in Type Design

1. **Shallow Bucketed Intersections (Never Deeply Merged `Record<string, Endpoint>`):**
   Plugins contribute into **five isolated shallow buckets** (`schema`, `api`, `mcp`, `catalog`, `client`) rather than one monolithic recursive intersection.
2. **Bounded Tail-Recursive Tuple Walker with `IsAny` Guards:**
   ```ts
   type IsAny<T> = 0 extends 1 & T ? true : false;
   type SafeObj<T> = IsAny<T> extends true ? {} : T;

   type MergePluginBucket<
     TPlugins extends readonly OrionPlugin[],
     TKey extends keyof OrionPluginInference,
     TAcc = {},
   > = TPlugins extends readonly [
     infer Head extends OrionPlugin,
     ...infer Tail extends readonly OrionPlugin[],
   ]
     ? MergePluginBucket<Tail, TKey, TAcc & SafeObj<Head["$Infer"][TKey]>>
     : TAcc;
   ```
   Tuple length is soft-bounded (`<= 20` active plugins per config; `orion check` warns at `18+` before approaching TS serialization limits).
3. **Nominal Public Types (`TS4023` Prevention):**
   Every inferred return type references explicitly exported interfaces (`export interface OrionSessionDto`, `export interface OrionAppContext`) so consumer `tsc --declaration` builds never leak `.pnpm/` paths.
4. **Variance-Safe Client Pairing:**
   Client plugins carry only phantom server references (`$InferServerPlugin?: TServer`), with explicit `readonly` / covariant output markers tested in CI against variance collapse.

### 2.2 Core Adapter Contracts (`@orionstack/core`)

```ts
// 1. Plugin Contract (Zero-runtime-$Infer overhead)
export interface OrionPlugin<
  TId extends string = string,
  TInf extends OrionPluginInference = OrionPluginInference,
> {
  readonly id: TId;
  readonly version: string;
  readonly $Infer: TInf; // Phantom type only (undefined at runtime)
  env?: () => Record<string, ZodType>;
  schema?: () => DrizzleTableContribution[];
  api?: () => RouterContribution[];
  mcp?: () => McpToolContribution[];
  catalog?: () => JsonRenderCatalogEntry[];
  onSync?: (ctx: SyncContext) => Promise<void>;
}

// 2. Database & Auth Adapter Contracts (Swap-insulation against vendor churn)
export interface AuthSessionContract {
  getSession(headers: Headers): Promise<AuthResult<OrionSessionDto | null>>; // Never swallows infra errors as null!
  requireSession(headers: Headers): Promise<OrionSessionDto>;
  requireRole(headers: Headers, roles: readonly string[]): Promise<OrionSessionDto>;
}

// 3. BillingAdapter (Unified across Stripe, Polar, Dodo, Autumn, Chapa REST, Paystack REST)
export interface BillingAdapter {
  readonly id: "stripe" | "polar" | "dodo" | "autumn" | "chapa" | "paystack";
  createCustomer(input: CreateCustomerInput): Promise<{ externalId: string }>;
  createCheckout(input: CreateCheckoutInput): Promise<{ url: string; sessionId: string }>;
  verifyWebhook(rawBody: string | Uint8Array, headers: Headers): Promise<NormalizedBillingEvent>;
  syncSubscription(customerId: string): Promise<SubscriptionState>;
  gate(customerId: string, featureKey: string): Promise<{ allowed: boolean; remaining?: number }>;
}

// 4. ServiceConnector (Lazy OAuth / CLI / Branching)
export interface ServiceConnector {
  readonly id: string;
  readonly category: "vcs" | "database" | "deploy" | "sandbox";
  readonly repoHome: string; // Verified against npm repo field on install
  mcpEndpoint?: { url: string; readOnlyParam?: string; specVersion: "2025-11-25" };
  supportsBranching?: boolean;
  connect(opts: { readOnly?: boolean; ttlSeconds?: number }): Promise<ConnectResult>;
}
```

---

## 3. VFS Workspace Composer, Compiler & Guardrail Sync Engine (`@orionstack/compiler`)

### 3.1 The 6-Stage Compilation Pipeline

Every mutating command (`init`, `g`, `add`, `sync`) executes deterministically inside the same pipeline:

```text
  [1. Load Context] ──► [2. Matrix Validation] ──► [3. VFS Composition]
   orion.json +          compatibility-rules.ts     memfs: Base + Modules
   orion.config.ts       + squat-pkg check          + JSON/versions.lock
   (jiti + paths AST)                               + oRPC/Scalar/MCP glue
                                                            │
  [6. Sync & Check] ◄── [5. Guardrailed Flush] ◄── [4. Scoped Transforms]
   .orion/generated/     isSafeTarget (no symlink)  ts-morph (config/specs)
   + oxfmt formatting    isContentSame skip         postcss (@theme / :root)
   + orion.json write    prompt / --diff / .env     drizzle-kit diff check
```

### 3.2 Strict "Generated Contract vs. User-Owned Business Code" Boundary

To eliminate AST corruption on customized files:

- **Machine-Owned (Always Regenerated on `orion sync`):** `.orion/generated/` (`mcp-registry.ts`, `catalog-registry.ts`, `openapi.json`, `capabilities.meta.json`) and `orion.json` manifest.
- **Declarative Anchor Files (Narrow `ts-morph` Array/Object Insertions Only):** `orion.config.ts` (`plugins: [...]` array), `src/env.ts`, `src/db/schema/index.ts`.
- **User-Owned Domain Files (`dal.ts`, `page.tsx`, `table.tsx`, `form.tsx`):** Created once by `orion g`; subsequent updates either target declarative spec files (`*.spec.ts`) or pass through **`shadcn` Guardrails**:
  1. `isContentSame(existing, incoming)` (normalizing CRLF and alias vs. relative imports) $\rightarrow$ silent skip.
  2. `.env` / `.env.example` $\rightarrow$ key-wise append only (never overwrites existing secrets).
  3. Differing user-modified file $\rightarrow$ prints unified diff, prompts in TTY, fails in non-TTY unless `--overwrite` / `--force`.
  4. `--dry-run` / `--diff` $\rightarrow$ aborts before disk flush and prints structured JSON diff to `stdout`.
  5. `assertSafeWritePath()` $\rightarrow$ blocks `..` traversal and writes through symlinks.

### 3.3 Backward-Compatible Preset Encoding (`packages/registry`)

Modeled directly on `shadcn` CLI v4’s `preset.ts`:

- Version-prefix character (`a` = v1, `b` = v2) + bit-packed base62 integers using multiplication/modulo (`< 53 bits` JS safe integer ceiling).
- Value arrays (`frameworks`, `dbs`, `deploys`, `styles`, `themes`, `fonts`, `bases`, `plugins`) obey the **append-only evolution contract**: never reorder entries; new enum defaults sit at index `0`.

### 3.4 Schema-Driven Capability Registry (`@orionstack/registry`)

Modeled on `cloudflare/cf` 1.0:

- Every CLI generator and component primitive registers a `defineCapability({ id, category, tags, schema: ZodObject, dryRunStrategy, compile })`.
- At Orion build time, one compiler pass emits `_meta/commands.json` + `_meta/schemas.json`.
- At runtime, `lazyCommand()` keeps cold CLI startup fast by only loading the selected capability chunk, while `MiniSearch` powers `orion cli search` in `< 10ms` offline.

---

## 4. Headless Harness Kernel, Agent Mode & `DecisionModelV4` Engine

### 4.1 Headless Kernel & Process Separation (`@orionstack/harness`)

Inspired by `t3code` (`orchestration-v2`) and `opencode`, the kernel runs as a headless Node ESM server with three thin interfaces:

```text
                ┌──────────────────────────────────────┐
                │   HEADLESS HARNESS KERNEL (Node ESM) │
                │  Orchestrator ─► EventLog ─► Workers │
                │  • Worktree & Hidden-Ref Checkpoints │
                │  • Plan / Build Permission Engine    │
                └─────┬──────────────┬────────────┬────┘
                      │              │            │
        ┌─────────────▼──┐    ┌──────▼──────┐   ┌─▼─────────────────┐
        │ Pure-JS Ink TUI│    │ --json /    │   │ `orion mcp`       │
        │ (+ mini mode)  │    │ --dry-run   │   │ (2025-11-25 Spec  │
        │ Human TTY      │    │ CLI Pipes   │   │  + Code Mode)     │
        └────────────────┘    └─────────────┘   └───────────────────┘
```

### 4.2 Role-Adaptive External Agent Protocol

1. **`agent-context` Detection:** Inspects environment variables for 19+ external harnesses (`CLAUDECODE`, `CODEX_CLI`, `OPENCODE`, `CURSOR_TRACE_ID`, `DEEPSEEK_HARNESS`, `CI`, etc.) and `!process.stdout.isTTY`.
2. **Automatic Mode Switch:**
   - **Human TTY:** Enables System 2 (`ToolLoopAgent` via BYOK / Ollama / `HarnessV1`) + System 1 (`DecisionModelV4`) + Interactive TUI (`question` tool).
   - **External Harness / Non-TTY:** Disables internal System 2 LLM completely (**0 extra LLM keys needed**); prepends `AGENT_DISCOVERY_HELP` steering agents to `orion cli search` and `orion schema`; routes `stdout` strictly to structured JSON (`null` outputs empty stream for `jq`); routes diagnostics/progress to `stderr`; maps aborted confirmations to distinct non-zero exit codes (`2` = validation/missing flags, `3` = aborted confirmation).
3. **External Delegation (`HarnessV1`):** When Orion itself invokes an external agent for complex business-logic edits, it uses `@ai-sdk/harness` (`HarnessV1`) adhering strictly to `t3code` rules: read capabilities rather than provider names, never emulate missing permission modes, and test with recorded replay fixtures.

### 4.3 3-Tier `DecisionModelV4` & Compound-Error Shield (`@orionstack/ai`)

1. **Tier 1 (Native Decision Endpoints):** `openai.decisionModel('gpt-6-luna')`, `google.decisionModel('gemini-decision-2')`, `typeSafeAi.decisionModel('jev-latest')`, or Cloudflare `clef-2` (Workers AI / OpenRouter).
2. **Tier 2 (Universal Adapter Fallback):** `Experimental_DecisionLanguageModel` wrapping any `LanguageModelV4` (`claude-haiku-4-5` or local Ollama via `ai-sdk-ollama@4.7.1`) for `choice`, `score`, and `boolean` questions (enforcing compile/runtime rejection of `box`, image-only files, and explicit model instances bypassing implicit Gateway fallback).
3. **Tier 3 (Offline & CI):** `decision-mock-model-v4` for tests + deterministic keyword/default resolver when offline.
4. **2-Stage Bounded Classification Funnel:**
   - Stage 1 (`MiniSearch`, 0 tokens): Narrows 1,000+ capabilities to top 5 candidates.
   - Stage 2 (`experimental_decide`): Selects **1 Composite Archetype** + max 6 override choices/booleans + safety gate probability (`boolean`). Zod schema fills remaining tested defaults.

### 4.4 Git Worktrees & Checkpoints (`--worktree`)

Each autonomous task optionally spawns an isolated Git worktree (or **Cloudflare Artifact** branch in cloud CI), capturing pre-edit states as hidden refs (`refs/orion/checkpoints/<turnId>`) so user commit history stays clean and failed generations roll back in milliseconds.

---

## 5. Multi-Framework `WebAdapter` & Data Access Boundary

### 5.1 Shared Core vs. Thin Framework Shell

- **Shared (`100% Framework-Blind`):** `packages/db` (`drizzle-orm 0.45.4` + `@libsql/client 0.18.0` / `@neondatabase/serverless 1.2.2`), `packages/auth` (`better-auth 1.7.31`), `packages/api` (`oRPC 1.17.4` contracts + OpenAPI 3.1 + Scalar), `packages/ui` (`tailwindcss 4.3.5` + `shadcn 4.24.1` + `@tanstack/react-table 9.3.1` + `@tanstack/react-form 1.33.6` + `@json-render/core 0.24.0`).
- **Thin Fork (`apps/web/src/adapter/`):**
  - **`next@16.5.3` Adapter:** Uses RSC + `<OrionHydrate>` (`QueryClient` per request via React `cache()`), `src/proxy.ts` (Node runtime only; headers/routing only—never auth!), Server Actions / Route Handlers calling `dal.ts`, `nuqs` search params, and `/_next/mcp`. Supports Cloudflare deployment via `@opennextjs/cloudflare` or `vinext` (experimental).
  - **`@tanstack/react-start@1.170.1` Adapter:** Uses typed `validateSearch` (avoiding `nuqs#1127`), `createServerFn` + `createMiddleware` calling `dal.ts`, Nitro preset targets (`vercel`, `cloudflare-pages`, `node`, `bun`), plus Orion-generated guards for `#5795` (explicit router entry resolution), `#7189` (joining duplicate `Set-Cookie` headers), `#8280/#8333` (explicit JSON/response envelope validation), and `#7527/#7740` (Workers prerender config checks).

### 5.2 Data Access Layer (DAL) Security Architecture

```text
  HTTP / Server Action / createServerFn / oRPC / /api/mcp
                          │
                          ▼
         ┌─────────────────────────────────┐
         │  features/<domain>/dal.ts       │  <── import "server-only"
         │  1. requireSession() / RBAC     │      (Never trust proxy.ts!)
         │  2. Enforce tenantId / schoolId │
         │  3. Execute Drizzle Query       │
         │  4. Return Explicit DTO Only    │  <── Never leak raw DB rows
         └─────────────────────────────────┘
```

---

## 6. Security Verification & MCP Architecture (`@orionstack/security`)

### 6.1 MCP Architecture (`2025-11-25` Spec + Code Mode)

- **Discovery & Auth:** Serves Streamable HTTP at `/api/mcp` with `/.well-known/mcp.json`, CIMD client registration default (DCR fallback), RFC 8707 audience/resource indicator enforcement (`MUST NOT accept tokens not issued for this MCP server`), and zero session-based authentication.
- **Code-Mode Execution:** Exposes compact `search` + `execute` meta-tools over generated typed oRPC TypeScript SDKs. Runs inside `@ai-sdk/code-mode` QuickJS contexts (30s timeout, 10s CPU, 64MB RAM, 1MB result, 256 bridge cap) or Cloudflare V8 Isolates (`globalOutbound: null`, capability bindings, approval interrupts, signed continuations).
- **Supply-Chain & Tool Integrity:** `.orion/mcp-lock.json` stores SHA-256 hashes of every registered tool descriptor; runtime/CI mismatch aborts execution (preventing rug-pull/TOCTOU & poisoning).

### 6.2 `orion check` Dual Static + Runtime Verification Matrix

| Security / Quality Layer     | Static Engine (`oxlint` + `tsgolint v7` + `ast-grep`)                                                                    | Runtime Engine (`Vitest 5` + `MSW 3` + `Playwright`)                                                                                  |
| :--------------------------- | :----------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| **Proxy / Authz Boundary**   | Fails if `proxy.ts`/`middleware.ts` imports auth/session/DB; verifies `dal.ts` imports `requireSession`                  | Playwright fires `x-middleware-subrequest`, duplicate query params (`?a=1&a=2`), and segment-prefetch probes against protected routes |
| **RSC Flight & Secrets**     | Forbids `distDir` overrides; `prefer-redacted-config`; scans `.next/static` & HTML for secret literals                   | Negative Flight `$`-chunk payload probes against Server Function endpoints; verifies pinned patched React (`19.3.1`)                  |
| **Cache & Tenant Isolation** | Flags cookie/header reads inside `"use cache"` blocks; flags DB queries outside `dal.ts`                                 | Two-session cache-bleed test; **12-case Playwright cross-tenant IDOR suite**                                                          |
| **MCP & Agent Safety**       | `no-raw-mcp-registration`; `no-unbounded-retry`; forbid outbound `Authorization` header passthrough                      | Descriptor SHA-256 verification; token-audience rejection test; payload size limits                                                   |
| **Dependency Integrity**     | Validates package repository URLs & blocks npm squats (`autumn`, `useautumn`, `chapa`, `chapa-node`, `paystack`, `wasp`) | `npm` registry dist-tag & known-CVE version audit (`next` LTS, `@modelcontextprotocol/sdk`)                                           |

---

## 7. Benchmark Harness Architecture & Commercial Control Plane Boundary

### 7.1 Automated Benchmark Infrastructure (`bench/` & `evals/`)

Modeled strictly on `t3code` (`16_performance-regressions.md`) and `vercel/ai`:

- **CLI & Compiler (`hyperfine`):** Alternating A/B on pinned `ubuntu-latest`, `windows-latest`, and `macos-latest` runners (`--warmup 3 --min-runs 12`, `--no-native` Windows verification) + A/A noise floor calibration + >10% p95 regression PR gate.
- **Decision Evals (`evals/decision/`):** Versioned 10-question routing + 30-question UI-config tasks across `decision-mock-model-v4` (every PR) and live providers (nightly budget-capped).
- **Agentic A/B Eval (`evals/agentic/`):** Control (`create-next-app` + manual libs) vs. Treatment (`orion init` + `AGENTS.md` + `orion mcp` + `orion check`), driven via `@ai-sdk/harness-claude-code` & `@ai-sdk/harness-codex` inside `@vercel/sandbox` / `@cloudflare/sandbox` across $N \ge 5$ seeds, committing raw transcripts and 12-case IDOR pass rates.

### 7.2 MIT Core vs. Commercial Control Plane (`Orion Cloud`)

```text
  LOCAL / OSS (100% MIT FOREVER)              ORION CLOUD / ENTERPRISE (COMMERCIAL)
  ──────────────────────────────              ───────────────────────────────────
  • @orionstack/core, cli, compiler,          • Orion Guard CI (Hosted PR security &
    harness, security, plugins, adapters        IDOR gate + compliance badges)
  • BYOK / BYO-sub / Ollama / Tier 1 CLI      • Hosted MCP Ops Gateway + Slack/Web
  • Local QuickJS Code-Mode & orion check       Blast-Radius Approval Queue + Audit Vault
  • Ejectable standard TypeScript apps        • Managed Decision Gateway + Org Fine-Tuning
                                              • SAML 2.0 / SCIM · SOC2/HIPAA BAA Packs
                                              • Air-Gapped Control Plane + CVE SLAs
```

---

### Next Step: Deliverable 3 of 4

If this **Master Technical System Design v1.0** looks rock-solid, say **"Proceed to Deliverable 3"** and I will generate the **Orion `v0.1` Focused PRD**—cutting the scope cleanly down to the smallest, bulletproof, breathtaking `v0.1` wedge we can immediately build, test, and ship!

========================================

With all three research missions complete and source-verified, here is **Deliverable 1 of 4**: the **Complete Locked Master Orion PRD**.

This document serves as the single authoritative blueprint for Orion’s entire multi-phase direction, grounded strictly in the verified versions, CVEs, architectural laws, and commercial mechanics from Reports #1–#3. Once you review this Master PRD, we will move sequentially through:

- **Deliverable 2:** Master Technical System Design & Specifications
- **Deliverable 3:** Orion `v0.1` Focused PRD
- **Deliverable 4:** Orion `v0.1` Detailed Implementation Technical System Design

---
