# ORION — Complete Master Product Requirements Document (PRD)

**Version:** `1.0 (Locked Master Specification)` · **Baseline Date:** December 19, 2026  
**Brand & Namespace:** **Orion** (`@orionstack/*`, binary: `orion`, initializer: `create-orion`)  
**Core License:** MIT Open Source (all framework, CLI, plugins, and templates) + Reserved Trademarks (`TRADEMARK.md`)

---

## 1. Executive Summary & Category Definition

### 1.1 What Orion Is

Orion is a **Deterministic Full-Stack Application Platform, Schema-Driven Compiler, and AI-Native Control Plane** for modern TypeScript product engineering.

It unites four capabilities that currently live fragmented across disconnected tools:

1. **Declarative Plugin Architecture (`orion.config.ts`)**: Better Auth–style zero-augmentation TypeScript inference across database, API, UI, auth, and MCP surfaces.
2. **Guardrailed Lifecycle Compiler (`orion init`, `g`, `add`, `sync`, `check`, `migrate`)**: A virtual-filesystem (VFS) + AST compiler that generates and safely maintains idiomatic, ejectable TypeScript code from Day 0 through Day N.
3. **Multi-Surface Harness & Decision Engine (`orion`)**: A headless Node ESM kernel serving an OpenCode-style pure-JS TUI for humans, strict `--json`/`--dry-run` + MCP surfaces for external agents (`Claude Code`, `Codex`, `OpenCode`, `Cursor`), and `DecisionModelV4` acceleration (`experimental_decide`) for smart intake, UI/component archetype configuration, and safety gating.
4. **Full-Lifecycle Runtime Operations (`orion --env prod` & `Orion Cloud`)**: Authenticated post-deployment operations against live Orion apps via `/api/mcp` (`2025-11-25` MCP spec), backed by CVE-grounded verification contracts.

### 1.2 The Unserved Wedge (Verified Market Gap)

Independent 2025–2026 studies (**Crissy Field** Nov 2026: 30% of record-serving Lovable+Supabase apps expose email-bearing tables; **RedAccess** May 2026: 5,000 of 380,000 vibe-coded corporate apps hold sensitive data; **Wiz** Sep 2025: 20% risk rate) prove that AI app builders ship speed without authorization boundaries or reproducible state. Meanwhile, legacy meta-frameworks died from build-time magic (`Blitz.js`) or monolithic lock-in (`RedwoodJS`), and static boilerplates stop helping after Day 0 (`create-t3-app`) or clobber edits (`next-forge`).

**Orion’s thesis:** _Make deterministic architecture, verified multi-tenant security contracts, and agent-native MCP governance the path of least resistance—for both human engineers and coding agents._

---

## 2. The 12 Architectural Laws of Orion (Non-Negotiable Invariants)

1. **Never patch host-framework internals** _(Blitz lesson)_: Emit standard protocols (`fetch`, Server Actions, `createServerFn`, oRPC HTTP) with zero build-time bundler magic.
2. **No proprietary runtime DSLs** _(Wasp / RedwoodSDK lesson)_: All generated files are standard, readable, ejectable TypeScript.
3. **Adapters, never monolithic lock-in** _(Redwood / Better Auth Vercel-acquisition lesson)_: DB, Auth, Web Framework, API, AI/Decision, Billing, Sandbox, and Deploy layers sit behind thin swappable interfaces.
4. **Authz lives strictly in `features/*/dal.ts`** _(Next.js Dec 2026 doctrine + `CVE-2025-29927`)_: `proxy.ts` / `middleware.ts` is strictly a network boundary, never an authorization boundary.
5. **`sync` is the product, not just `init`** _(create-t3-app / shadcn lesson)_: Every mutating command uses `orion.json` manifest persistence + `shadcn`-grade guardrails (`isContentSame` skip, prompt, `--overwrite`, `--dry-run`, `--diff`, `.env` key merge).
6. **Security defaults are the moat**: Static lint (`oxlint` + `ast-grep`) and runtime contract suites (IDOR, Flight negatives, cache bleed, MCP descriptor hashing) ship from `v0.1`.
7. **Docs & CLI are machine-readable APIs from Day 1** _(Tailwind Labs lesson + `cf` pattern)_: Ship `llms.txt`, `orion cli search`, `orion schema`, `--json`, and `orion docs mcp` at launch.
8. **Zero mandatory account, zero token reselling** _(t3code invariant)_: Local CLI & harness run with BYO subscriptions (`@ai-sdk/harness-*`), BYOK, local Ollama, or 0-token Tier 1 compilation.
9. **Pure-JS terminal UI over headless kernel** _(opencode Windows/Bun lesson)_: Headless Node ESM kernel with Ink / `@json-render/ink` UI + inline `mini` fallback.
10. **Bounded `DecisionModelV4` usage** _(compound-error & provider reality)_: Route via composite archetypes + limited overrides + safety gates—never 64 unguarded coin flips—with `DecisionLanguageModel` and deterministic mocks as universal fallbacks.
11. **Zero silent error-swallowing or bare RC pins** _(Better Auth `#10566` + Prisma/Drizzle RC audit)_: Explicit TTL/error semantics; pinned working sets verified against npm `dist-tags`.
12. **Every performance or token claim requires a committed benchmark artifact** _(t3code benchmark discipline)_: Alternating A/B harness runs only; no fabricated marketing numbers.

---

## 3. Target Personas & Jobs-to-be-Done (JTBD)

| Persona                                                                               | Primary Mode                                     | Core JTBD                                                                                                                                                                 |
| :------------------------------------------------------------------------------------ | :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Indie Founder / Solo Builder**                                                      | `orion` Interactive Harness (TUI)                | Launch a production-grade, multi-surface SaaS (Landing, Web, Admin, Docs, Billing) in days—not weeks—with zero signup walls or vendor lock-in.                            |
| **Product Engineering Team (2–50 Devs)**                                              | Deterministic CLI + `orion sync` + `orion check` | Enforce uniform architecture, Drizzle migrations, IDOR security contracts, and upgrade safety across multiple developers and apps.                                        |
| **External Coding Agents (`Claude Code`, `Codex`, `OpenCode`, `Cursor`, `DeepSeek`)** | `orion mcp` + `--json --dry-run` + `AGENTS.md`   | Discover Orion capabilities in <1k tokens, compile error-free vertical slices without writing boilerplate, and verify security via machine-readable `orion check --json`. |
| **Production Operator / Technical Admin**                                             | `orion --env prod` / `Orion Cloud`               | Query and operate live deployed Orion applications safely via authenticated `/api/mcp` with `DecisionModelV4` blast-radius approval gates and audit logs.                 |

---

## 4. Pinned Technology Architecture & Adapter Matrix (Dec 2026)

All dependencies target Node **`^22.12.0 || ^24.0.0 || >=26.0.0`** and TypeScript **`7.1.2`** (aligned with `tsgolint v7`).

| Layer                            | Primary Standard                                                                                                                                                                                                                                                                                                                                                                                                            | Supported Alternatives / Secondary Adapters                                                                                                                                                                                                         | Locked Constraints                                                                                                                            |
| :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **Web Framework (`WebAdapter`)** | **`next@16.5.3`** (Active LTS `16.5.2+`, `react@19.3.1`, Turbopack, `cacheComponents: true`, `proxy.ts`, `/_next/mcp`)                                                                                                                                                                                                                                                                                                      | **`@tanstack/react-start@1.170.1`** (Vite + Nitro); Cloudflare **`@opennextjs/cloudflare@1.21.2`** or **`vinext@1.4.9`** (experimental)                                                                                                             | `next` primary in `v0.1`; `Start` supported in `v0.2` with Orion-owned entry, Bun cookie-join, response-contract, & Workers prerender guards. |
| **Database & ORM (`DbAdapter`)** | **Local:** `@libsql/client@0.18.0` (0% Windows build failure)<br>**Managed:** **Neon** (`@neondatabase/serverless@1.2.2`, copy-on-write branching + TTLs)<br>**ORM:** `drizzle-orm@0.45.4` + `drizzle-kit@0.31.11`                                                                                                                                                                                                          | **Test parity:** `@electric-sql/pglite@0.6.3`<br>**Managed:** Supabase (`2.120.1`), PlanetScale Postgres (`2.0.0`), Prisma Postgres<br>**Edge:** Cloudflare D1<br>**ORM:** Prisma `7.10.1`<br>**Future local:** `node:sqlite` (post-Drizzle 1.0 GA) | **NEVER** default to `better-sqlite3` (Windows `node-gyp` bugs), `drizzle-orm` `1.0.0-rc.6`, or `prisma` `8.0.0-rc.45` CLI.                   |
| **Auth (`AuthAdapter`)**         | **`better-auth@1.7.31`** (`org`, `admin`, `passkey`, `2fa`, `mcp`, `oauth-provider`, `cimd`)                                                                                                                                                                                                                                                                                                                                | Swap contract in `packages/auth` (insulates against vendor/M&A shifts)                                                                                                                                                                              | Configurable identity keys (never hardcode required email/name for all flows); never convert errors to `null`.                                |
| **API & Interactive Docs**       | **`oRPC@1.17.4`** (`@orpc/server`, `client`, `contract`, `openapi`, `react-query`) + **`Scalar`** (`@scalar/nextjs-api-reference@0.12.32`)                                                                                                                                                                                                                                                                                  | **`tRPC@11.37.2`** (RPC-only option); **`hono@5.0.3`** transport                                                                                                                                                                                    | Enforce Zod 4 across Hono OpenAPI (`@hono/zod-openapi@1.6.4` rejects Zod 3).                                                                  |
| **UI, State & TanStack**         | **`tailwindcss@4.3.5`**, **`shadcn@4.24.1`**, **`zustand@5.1.0`**, **`nuqs@2.10.3`** (Next.js) / `validateSearch` (Start), **`@tanstack/react-query@5.108.9`**, **`@tanstack/react-form@1.33.6`**, **`@tanstack/react-table@9.3.1`**                                                                                                                                                                                        | `@tanstack/ai-react@1.5.0` optional client UI; `@tanstack/db` deferred until post-RC GA                                                                                                                                                             | Version-prefixed base62 presets (<53 bits, append-only); Zustand store-per-request SSR discipline.                                            |
| **Validation & Env**             | **`zod@4.6.7`** + Standard Schema `@standard-schema/spec@^1.1.0` + **`@t3-oss/env-nextjs@0.13.11`**                                                                                                                                                                                                                                                                                                                         | Valibot / ArkType via Standard Schema                                                                                                                                                                                                               | Block Zod-3 stragglers (`ollama-ai-provider` v1, community `fumadocs-mcp`).                                                                   |
| **AI, Decision & Gen-UI**        | **`ai@7.1.15`**, **`@ai-sdk/harness@2.0.8`**, **`@ai-sdk/code-mode@2.0.15`**, **`@json-render/core@0.24.0`** (`defineCatalog` + SpecStream)<br>**Decisions (`DecisionModelV4`):** Native (`gpt-6-luna`, `gemini-decision-2`, `@ai-sdk/typesafe-ai@3.0.56`, `clef-2` Workers AI) $\rightarrow$ Fallback (`Experimental_DecisionLanguageModel` w/ Haiku or `ai-sdk-ollama@4.7.1`) $\rightarrow$ CI (`decision-mock-model-v4`) | **`vercel/eve@1.21.0`** (`agent/` + Workflow SDK `2.0.137`) / Cloudflare `Agents` SDK                                                                                                                                                               | `box` question type disallowed on adapter-tier models; explicit model instances always passed (no gateway implicit fallback).                 |
| **MCP, Sandboxes & Docs**        | **`@modelcontextprotocol/sdk@1.32.3`** (`2025-11-25` spec, CIMD, RFC 8707, SEP-1865 `ui://`), **`mcp-handler@2.6.0`**, **`fumadocs-*`** (`17.0.2`/`16.1.5`/`13.0.0`) + **`orion docs mcp`**                                                                                                                                                                                                                                 | **`@cloudflare/sandbox@1.0.3`** + **Cloudflare Artifacts**, **`@vercel/sandbox@5.4.1`**                                                                                                                                                             | Exact `zod` alignment (`4.4.3` override) when using `@cloudflare/vitest-pool-workers@0.23.0`.                                                 |
| **Billing (`BillingAdapter`)**   | **Tier 1:** `@better-auth/stripe@1.7.31`, `@polar-sh/better-auth@3.0.3` (Node `>=24` noted)                                                                                                                                                                                                                                                                                                                                 | **Tier 2:** `dodopayments@2.67.0`, `autumn-js@1.6.161`, **Chapa REST** (`developer.chapa.co`), **Paystack REST** (HMAC-SHA512)                                                                                                                      | Explicit blocklist tests against squat packages (`autumn`, `useautumn`, `chapa`, `chapa-node`, `paystack`, `wasp`).                           |
| **Email & Storage**              | **`resend@6.50.0`** + **`@react-email/components@1.0.12`**; **`aws4fetch@1.0.20`** (edge-portable R2/S3/MinIO)                                                                                                                                                                                                                                                                                                              | **`nodemailer@10.6.8`** (SMTP/Docker); `@aws-sdk/client-s3@3.1194.0` (CLI tooling)                                                                                                                                                                  | `aws4fetch` default at runtime for Workers portability.                                                                                       |
| **Quality & Testing**            | **`oxlint@1.98.0`** (`tsgolint v7` stable) + **`oxfmt@0.83.0`**, **`vitest@5.1.2`**, **`msw@3.0.12`**, **`@playwright/test@1.66.1`**, **`@axe-core/playwright@4.14.1`**                                                                                                                                                                                                                                                     | **`@biomejs/biome@2.6.11`** (documented alternative); `@cloudflare/vitest-pool-workers@0.23.0`; `ast-grep`                                                                                                                                          | Custom `oxlint`/ast-grep security rules modeled on `oxlint-plugin-t3code`.                                                                    |

---

## 5. Master Functional Requirements

### FR-1: Headless Kernel, Pure-JS TUI & Role-Adaptive Agent Mode

- **FR-1.1 Headless Node ESM Kernel:** All CLI, compiler, decision, and harness logic lives in a headless Node `>=22.12` ESM kernel; TUI, JSON CLI, and MCP servers are thin clients over the same core.
- **FR-1.2 Interactive Human TUI (`orion`):** Pure-JS (`Ink` / `@json-render/ink`) avoiding Zig/Bun native Windows failure modes, with a `mini` inline fallback when alternate-screen fails. Features centered Home $\rightarrow$ docked session, auto-expanding composer, `/` command palette (`/init`, `/sessions`, `/plan`, `/build`, `/model`, `/api`, `/agents`, `/check`, `/deploy`, `/sidebar`, `/new`, `/clear`, `/help`, `/exit`), `question` multi-select/text prompts, and `t3code`-style `--worktree` git isolation with hidden-ref checkpoints.
- **FR-1.3 Role-Adaptive External Agent Mode:** Detects 19+ external harnesses (`agent-context` env contract: Claude Code, Codex, OpenCode, Cursor, DeepSeek, Cline, etc.) and non-TTY invocation. Automatically **disables Orion's internal System 2 LLM** when driven externally (requiring zero Orion LLM keys), returning deterministic `stdout` JSON and `stderr` diagnostics with `AGENT_DISCOVERY_HELP` injection.

### FR-2: Schema-Driven Capability Registry & Code-Mode MCP (`cf` + `ai/code-mode` Pattern)

- **FR-2.1 Single-Source Capability Registry (`defineCapability`):** One Zod v4 registry generates CLI subcommands/flags, `_meta/commands.json`, `_meta/schemas.json`, `orion cli search` (MiniSearch), `orion schema`, `--dry-run` redaction previews, and MCP tools.
- **FR-2.2 Code-Mode App & CLI MCP (`orion mcp` & `/api/mcp`):** Rather than flooding agent contexts with 100+ tool schemas, expose compact `search` + `execute` meta-tools over generated typed TypeScript SDK contracts, executing in sandboxed QuickJS / V8 isolates (`@ai-sdk/code-mode` / `@cloudflare/sandbox`) with strict memory/CPU ceilings, `DIRECT_TOOL_CALL` bypass for core actions, and approval interrupts. Advertise discovery at `/.well-known/mcp.json` (`2025-11-25` CIMD + RFC 8707 spec).

### FR-3: VFS Workspace Composer, Guardrailed `sync` & Migrations

- **FR-3.1 Composable VFS Pipeline:** Renders orthogonal per-feature templates into `memfs` VFS, validates `compatibility-rules.ts` pre-write, performs JSON-level dep merges (`versions.lock.json`), applies narrow `ts-morph` / `postcss` mutations, runs `oxfmt` last, and writes `orion.json` manifest with exact reproducible flags.
- **FR-3.2 `shadcn`-Grade Mutation Guardrails (`orion sync` / `orion add`):** Implements `isContentSame` skip, interactive overwrite prompt (`--overwrite`/`--force`), `--dry-run`, `--diff`, key-wise `.env` merging, symlink-refusing path-traversal checks (`is-safe-target`), and deterministic `drizzle-kit` diffing with `unsafeChanges` / `schemaProblems` warnings.
- **FR-3.3 Version-Pinned Presets & `orion eject`:** Base62 bit-packed presets (<53 bits, append-only evolution rules) and version-pinned registry payloads; full `orion eject` path leaving standard TypeScript.

### FR-4: `DecisionModelV4` Intelligence Layer

- **FR-4.1 Dynamic Question Pruning:** Single `DecisionModelV4` pass evaluates the architectural question bank against the user's prompt to auto-infer obvious choices (e.g., Auth/Orgs for multi-tenant school/hotel apps; no DB for static landings) and ask only truly missing slots.
- **FR-4.2 Composite UI & Component Archetype Configuration:** Resolves finite `shadcn` `--preset` tokens, Tailwind v4 `@theme` profiles, and Smart Component props (`TanStack Table v9`, `Form v1`, `KpiGrid`, `ArticleCard`) via curated archetypes + limited overrides (preventing compound accuracy decay).
- **FR-4.3 Deterministic Fallbacks & Offline Mocks:** Uses `Experimental_DecisionLanguageModel` when dedicated decision endpoints are unavailable, heuristic fallback when offline, and `decision-mock-model-v4` for deterministic CI.

### FR-5: Declarative Plugin SDK & `$Infer` Type System (`orion.config.ts`)

- **FR-5.1 Performance-Safe `$Infer` Architecture:** Tail-recursive tuple walking with `IsAny` guards, shallow per-plugin intersections (avoiding `TS2590` / `25+ plugin` V8 crashes), nominal exported public types (preventing `TS4023`), and variance-stable client plugin pairing.
- **FR-5.2 First-Party Plugins & Adapters:** `auth`, `orgs`, `ai`, `mcp`, `storage`, `email`, `billing` (Tier 1: Stripe, Polar; Tier 2: Dodo, Autumn, Chapa, Paystack), `jobs`, `observability`.

### FR-6: Multi-Surface Monorepo, Landing Library & Deploy Adapters

- **FR-6.1 Modular Surfaces (`orion add app`):** `web`, `landing` (MIT template & section library), `admin`, `docs` (Fumadocs + Scalar + `orion docs mcp` + `llms.txt`), `api` (Hono + oRPC).
- **FR-6.2 Lazy `ServiceConnector`s (`orion connect`):** Zero Day-0 login wall; lazy OAuth/API-key wiring for GitHub (`github-mcp-server`), Neon (`readonly=true` + TTL branches), Supabase (`read_only=true` dev branches), PlanetScale, Vercel (`mcp.vercel.com`), Cloudflare (`cf` 1.0 + Artifacts/Sandbox).
- **FR-6.3 Deploy Adapters (`DeployAdapter`):** `docker` (`standalone` + compose), `vercel` (Fluid Compute + Vercel Sandbox), `cloudflare` (`cf` + `@opennextjs/cloudflare` or `vinext` + `Agents` SDK + Artifacts).

### FR-7: CVE-Grounded Security & Verification Engine (`orion check`)

Must ship both static (`oxlint` + `tsgolint` + `ast-grep`) and runtime (`Vitest 5` + `MSW 3` + `Playwright`) contracts covering:

- **Authz Boundary:** Error on auth/session checks in `proxy.ts`/`middleware.ts`; runtime probes firing `x-middleware-subrequest`, duplicate query params, and segment-prefetch bypasses.
- **RSC & Secrets:** Negative Flight `$`-chunk payload probes against Server Functions; disallow secret literals/source-map leaks and `distDir` overrides (`CVE-2025-55182`/`55183` & Dec 2026 wave).
- **Cache & Tenant Isolation:** Flag cookie/auth reads inside cached functions + 2-session cache-bleed test; flag raw DB calls outside `dal.ts` + 12-case Playwright cross-tenant IDOR suite.
- **MCP & Supply Chain:** Enforce `no-raw-mcp-registration`, descriptor hash-pinning (anti-rug-pull/TOCTOU), CI descriptor diffing (anti-poisoning), token-audience rejection (`2025-11-25` MCP spec MUSTs), `no-unbounded-retry`, and registry/repo-field + squat-package negative validation.
- **LTS/CVE Watch:** Flag known-vulnerable `next` / `@modelcontextprotocol/sdk` pins automatically.

### FR-8: Post-Deployment Runtime Ops (`orion --env prod`)

- Connect `orion` to any deployed Orion app's `/api/mcp` via OAuth 2.1 CIMD (inheriting the operator's exact RBAC role).
- Execute read queries via Code-Mode MCP immediately; gate all production mutations (`external_comms`, `billing`, `db_write`) behind `DecisionModelV4` risk scoring + human blast-radius approval + immutable `apps/admin` audit logs.

---

## 6. Distribution, Release Engineering & Quality Gates

- **Primary Channel:** `npm` (`npx @orionstack/cli@latest` / `npx create-orion@latest` / `npm i -g @orionstack/cli`) packaged with `tsdown` ESM + zero-postinstall platform `optionalDependencies` (leveraging `oxlint`/`oxfmt` directly; never Bun `--compile` ~90–195MB bloat).
- **Secondary Channel (Post-`v0.5`):** Registry-backed `curl` installer & Homebrew/Scoop formulas pulling identical npm-registry tarballs (preserving SLSA provenance).
- **Release & CI Pipeline:** `pnpm` + Changesets + GitHub OIDC `--provenance` SLSA Build L3 + SBOM (`npm sbom` CycloneDX) + `ubuntu`/`windows`/`macos` CI matrix (`node 22/24/26`) + `--no-native` Windows job + consumer `tsc --declaration` & `tsserver` perf regression gates + pre-announce published-artifact smoke test.
- **Reproducible Benchmarks (`t3code` + `hyperfine` + `ai/test`):** Alternating A/B benchmarks with A/A noise floors, committed JSON artifacts (`bench/results/`, `evals/decision/`, `evals/agentic/`), `@ai-sdk/harness-*` drivers for Agentic A/B evals, and strict policy against unpublished or unverified claims.

---

## 7. Phased Product Roadmap & Commercialization Blueprint

### 7.1 Development & Release Roadmap

| Release                                                      | Theme                              | Key Deliverables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :----------------------------------------------------------- | :--------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`v0.1` — "The Deterministic Kernel & Agent Wedge"**        | Lean, bulletproof single-app core  | `@orionstack/core` (contracts + `$Infer` + `orion.json`), `@orionstack/compiler` (VFS + `ts-morph` + `postcss` + `shadcn` guardrails), `@orionstack/cli` (`init`, `g feature`, `sync`, `check`, `cli search`, `--json`, `--dry-run`), headless harness + pure-JS `Ink` TUI (`/init`, `/plan`, `/build`, `/check`, `/exit`), Next.js `16.5.3` + `@libsql/client` + `drizzle 0.45.4` + `better-auth` + `oRPC` + `Scalar` + `Tailwind v4` + `shadcn` + `AI SDK 7` + `DecisionModelV4` + `/api/mcp` + full `orion check` security suite + `Vercel`/`Docker` adapters. |
| **`v0.2` — "Cloudflare, `TanStack Start` & Monorepo Suite"** | Multi-framework & edge expansion   | `--monorepo` (`web`, `landing` gallery, `admin`, `docs` Fumadocs + `orion docs mcp`, `api` Hono), `WebAdapter: tanstack-start@1.170.1`, Cloudflare adapter (`cf`, `@opennextjs/cloudflare`, `vinext`, `@cloudflare/sandbox`, `Artifacts`), `Node:sqlite` watch/migration readiness, `llms.txt` + `orion docs mcp`.                                                                                                                                                                                                                                                |
| **`v0.3` — "Ecosystem Connectors, Billing & Worktrees"**     | Full SaaS integrations & isolation | Lazy `ServiceConnector`s (`github`, `neon` TTL branches, `supabase` read-only), `BillingAdapter` (`stripe`, `polar`, `dodo`, `autumn-js`, `chapa` REST, `paystack` REST), `storage` (`aws4fetch`), `email` (`resend` + `nodemailer`), `t3code`-style `--worktree` + hidden checkpoints, `HarnessV1` external agent delegation (`@ai-sdk/harness-*`).                                                                                                                                                                                                              |
| **`v0.5` — "Code-Mode MCP & Day-2 Prod Ops"**                | Post-deploy app control plane      | Sandboxed QuickJS / V8 Code-Mode `/api/mcp` (`search` + `execute`), MCP Apps `ui://` (`SEP-1865`) widgets, `orion --env prod` blast-radius gated live app management, `orion ui` smart component customization (`orion ui table/card/dashboard`).                                                                                                                                                                                                                                                                                                                 |
| **`v1.0` — "Orion Cloud & Enterprise"**                      | Commercial scale & ecosystem SDK   | Public `defineCapability` & third-party plugin SDK, remote versioned registries, `orion upgrade` codemod engine, **Orion Guard CI** (GitHub App), **Orion Cloud** (MCP Approval Queue, Hosted Decision Gateway + fine-tuning, Private Registries), and Enterprise Compliance (SAML/SCIM, SOC2/HIPAA BAA, signed SBOMs, self-hosted control plane).                                                                                                                                                                                                                |

### 7.2 Commercialization & Sustainability Blueprint (Tailwind-Safe)

- **Free Forever (`MIT`):** Local CLI, TUI Harness, all core adapters, templates, security checks, and BYOK/BYO-subscription execution ($0 AI token subsidy burn for Orion).
- **Brand Moat (`TRADEMARK.md`):** Reserved Orion marks, official registry/domain/npm scope ownership.
- **Paid Control Plane (`Orion Cloud` & `Orion Guard CI`):**
  - **Free (`$0`):** Unlimited local OSS use; hosted cloud free tier (up to 3 connected apps / standard checks).
  - **Pro (`~$29–$49/mo`):** Hosted `Orion Guard CI` PR security verifier, `DecisionModel` gateway routing, cloud MCP audit history.
  - **Team (`~$549–$599/mo`):** SAML 2.0 + SCIM SSO, team RBAC, Slack/Mobile Blast-Radius Approval Queue, private generator/component registries, continuous CVE upgrade bots.
  - **Enterprise (`$2,499+/mo` + usage/BAA):** Self-hosted / air-gapped Docker/K8s control plane, custom policy-as-code packs, SOC2/ISO evidence bundles, HIPAA BAA add-on (`~$500/mo`), SLA support.
- **Ecosystem Sponsorships:** TanStack-style named Partner Tiers (launched once 3+ corporate users exist) + cloud credits for recognition only—never budgeted for core payroll.

---
