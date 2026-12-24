# Orion — Ecosystem & Features Description

**Document:** `02-ecosystem-and-features.md` (2 of 5)  
**Version:** `2.0 (Minimal POC Pivot)` · **Date:** December 24, 2026  
**Baseline Stack:** Next.js `16.5.3` · React `19.3.1` · Tailwind CSS `4.3.5` · `shadcn/ui` `4.24.1` · Vercel AI SDK `7.1.15` (`@ai-sdk/google` / `gemini-decision-2` + `gemini-2.5-flash`)

---

## 1. Ecosystem Architecture Overview

Orion is organized as an **agent-first developer toolchain** sitting cleanly beside your application codebase rather than inside its runtime. The ecosystem consists of **five active POC pillars** (UI-only focus right now) and a **clean Phase 2+ extension horizon** for backend, multi-framework, and cloud layers.

```text
  CALLING HARNESSES & DEVELOPERS
  Claude Code · Codex · OpenCode · Antigravity · Pi · Cursor · Human CLI
         │                                                   ▲
         │ drives via CLI (`--json`) or `orion mcp`          │ returns JSON / live HMR
         ▼                                                   │
┌────────────────────────────────────────────────────────────────────────┐
│                        ORION CORE ECOSYSTEM (POC)                      │
│                                                                        │
│  1. Per-Lib Option Adapters ──► Unified Option Registry (`MiniSearch`) │
│     (shadcn, Tailwind v4, TanStack Form/Table, Next.js, Zod)           │
│                                                                        │
│  2. Decision & Extraction Engine (Vercel AI SDK 7 + Google Gemini)     │
│     • `gemini-decision-2` (`experimental_decide`, 0 output tokens)     │
│     • `gemini-2.5-flash` (`experimental_extract`, standalone fallback) │
│                                                                        │
│  3. Deterministic JSX AST & Upstream `shadcn` Compiler                 │
│     • Cached `shadcn` registry installer (`~/.cache/orion/shadcn/`)    │
│     • PostCSS `@theme` CSS token mutator + `ts-morph` JSX emitter      │
│     • `memfs` VFS guardrails + `oxfmt` formatting                      │
│                                                                        │
│  4. Live Dev Supervisor (`orion dev` / `--watch`)                      │
│     • Boots `next dev --turbopack` on `http://localhost:3000`          │
│     • Feeds `tsc`, build & HTTP 200 checks straight into Decision Loop │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ emits pure, zero-lock-in React/TSX
                                ▼
┌────────────────────────────────────────────────────────────────────────┐
│              CLEAN GENERATED APP (`templates/base`)                    │
│  Standard Next.js 16.5.3 · React 19.3.1 · Tailwind v4 · shadcn/ui      │
│  ZERO Orion runtime dependencies · ZERO hardcoded domain code          │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Core POC Features & Capabilities (Active Scope)

### 2.1 Feature Pillar 1: External Harness Interoperability & Agent-First CLI

Orion treats external coding harnesses as first-class operators while remaining effortless for humans testing locally:

- **19-Harness Auto-Detection (`detectAgentContext`):** Automatically recognizes **Claude Code**, **Codex**, **OpenCode**, **Cursor**, **Antigravity**, **DeepSeek**, **Pi**, **Cline**, **Gemini CLI**, **Copilot CLI**, and non-TTY shells.
- **Strict Machine Contract (`cf`-inspired):**
  - `--json` emits clean parseable JSON exclusively to `stdout`; diagnostics, progress, and timings route strictly to `stderr`.
  - `--dry-run` and `--diff` preview exact VFS changes before touching disk.
  - Deterministic exit codes (`0` success, `1` runtime error, `2` missing flags/conflicts, `3` aborted, `4` check violation).
- **Universal Agent Grounding Files:** Every initialized workspace ships `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, and `llms.txt` pointing calling agents straight to `orion mcp`, `orion cli search`, and `orion schema`.
- **Stdio MCP Server (`orion mcp`):** Exposes Orion's search, schema inspection, single-pass decision UI builder, and verification tools over `@modelcontextprotocol/sdk` (`2025-11-25` spec) with zero stdout noise.
- **Zero Redundant TUI / Zero Redundant LLM:** Orion intentionally drops custom interactive terminal GUIs and internal frontier planners—relying on the calling harness (or lightweight `experimental_extract` when standalone) for free-form strings and business logic.

### 2.2 Feature Pillar 2: Clean-Room Base Starter (`templates/base`)

- **Zero Custom Orion Runtime Lock-In:** Unlike `templates/next-web` (which remains preserved in the repo for full-stack reference), `templates/base` imports **zero** `@orionstack/*` runtime packages inside `src/`. Every generated app is 100% vanilla Next.js `16.5.3` + React `19.3.1` + Tailwind CSS `4.3.5` + `shadcn/ui`.
- **Zero Hardcoded Domain Files:** Ships no pre-baked `todos`, no dummy dashboards, and no unused UI components. Starts with a minimal clean canvas (`src/app/page.tsx`, `layout.tsx`, `globals.css`, `src/proxy.ts`).
- **Pre-Configured Quality & Standards:** Ships `tsconfig.json` (TS 7 strict), `oxlint.config.ts`, `.oxfmtrc.json`, `components.json` (`shadcn` CLI v4), `vitest.config.ts`, and `next.config.ts` (`turbopack`).
- **Parent-Workspace Isolation:** Automatically detects if initialized inside an existing `pnpm-workspace.yaml` monorepo and isolates child `pnpm install` cleanly (`packages: []`).

### 2.3 Feature Pillar 3: Per-Library Option Adapters & Unified Option Registry

Instead of manually hardcoding shadow lists of UI variants and CSS classes inside Orion, **Per-Library Adapters** extract real options directly from installed/upstream packages into one **Unified Option Registry**:

| Adapter                      | Source Inspected Directly                                                   | Extracted Decidable Options                                                                                                                                                                                                                                                                         |
| :--------------------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`shadcn` Adapter**         | `shadcn` preset metadata & `ui.shadcn.com/r/` component/block registry JSON | Real preset axes (`style`, `base`, `baseColor`, `theme`, `font`, `radius`, `iconLibrary`, `menuColor`) + installable primitives (`card`, `input`, `button`, `checkbox`, `badge`, `tabs`, `select`, `table`, `dialog`, `sheet`, etc.) and variant props (`Button` variants/sizes, `Badge` variants). |
| **`Tailwind v4` Adapter**    | `tailwindcss` v4 `@theme` CSS variables & spacing/typography scales         | Light/dark mode, container widths, padding/gap scales, border/shadow tokens, grid/flex layout alignment classes.                                                                                                                                                                                    |
| **`TanStack Form` Adapter**  | `@tanstack/react-form` `.d.ts` via `ts-morph`                               | Validation timing (`onChange` / `onBlur` / `onSubmit`), submission state flags (`canSubmit`, `isSubmitting`), field array usage, and `shadcn` field control pairing.                                                                                                                                |
| **`TanStack Table` Adapter** | `@tanstack/react-table` `TableOptions` `.d.ts` via `ts-morph`               | Decidable feature booleans & modes (`enableSorting`, `enableColumnFilters`, `enableGlobalFilter`, `enableRowSelection`, `enableMultiRowSelection`, `enableHiding`), filtered to options Orion's emitter actually wires.                                                                             |
| **`Next.js` Adapter**        | `next` config `.d.ts` via `ts-morph`                                        | Safe decidable Next.js configuration booleans/enums (excluding unsafe flags like `distDir`).                                                                                                                                                                                                        |
| **`Zod` Universal Adapter**  | Any `ZodObject` / Standard Schema                                           | Walks `z.enum`, `z.boolean`, bounded `z.number` $\rightarrow$ flattened `DecisionModelV4` questions, then unflattens and validates responses back through the Zod schema.                                                                                                                           |

- **Key Hygiene:** Every adapter normalizes question IDs to Google-compliant `[A-Za-z0-9_-]{1,64}` keys (using `__` separator, e.g., `shadcn__radius`), attaches real JSDoc/schema descriptions as criteria, and records exact installed package versions.
- **2-Tier Option Narrowing:** To prevent sending hundreds of irrelevant options per request, each workflow step applies (1) **Task-Category Scoping** and (2) **`MiniSearch` Top-K Ranking** so only **15–35 directly relevant questions** are passed per `gemini-decision-2` call.

### 2.4 Feature Pillar 4: AI SDK 7 + Google Gemini Decision & JSX Tree Engine

Powered strictly by **Vercel AI SDK (`ai@7.1.15`)** + **`@ai-sdk/google`** (BYOK via `GOOGLE_GENERATIVE_AI_API_KEY` or `GEMINI_API_KEY`):

- **Real AI Models Only (Zero Runtime Mocks):**
  - **Decision Engine (`experimental_decide`):** Runs **`gemini-decision-2`** (Free Tier `200 RPM / 50K TPM / 10K RPD` at `$0.00`, Paid `$0.10/1M` input, **0 output tokens**). Evaluates `boolean` (`noul`), `choice`, and `score` questions in parallel single passes.
  - **Standalone Extraction Helper (`experimental_extract`):** When a human runs `orion` standalone without a caller harness supplying free-form strings, **`gemini-2.5-flash`** (same API key!) extracts only the tiny free-form payload (`title`, `placeholder`, `buttonLabel`, `itemFields`, `heading`). When Claude Code/Codex passes those directly, Orion skips extraction completely (`0` text-LLM tokens!).
- **2-Pass Batched Structural Grammar (Zero `json-render`, Pure JSX):**
  1. **Pass 1 (Macro Layout & Theme):** Decides `root_layout`, `outer_surface` (`card` / `panel` / `plain`), `max_width`, `shadcn` preset & Tailwind `@theme` tokens, and active page regions (`[form, list, filter-bar, header]`).
  2. **Pass 2 (Region Child Components & Reflected Options):** Simultaneously resolves child primitives inside every selected region (e.g., `form`: `react-state` vs `tanstack-form`, `inline-row` vs `stacked`, `<Input>`, `<Button>` variant; `list`: `divider-rows` vs `cards`, `<Checkbox>` toggle, delete button, priority `<Badge>`, `<Tabs>` filter, empty state).
- **Bounded Self-Verifying Loop (`maxSteps <= 10`):**
  Loops **Theme/Layout $\rightarrow$ Components $\rightarrow$ Verification** until **ALL hard deterministic gates pass** (`tsc --noEmit == 0`, `oxlint == 0`, `HTTP 200` on `localhost:3000` with zero runtime error overlay) **AND** `gemini-decision-2` evaluates `isGoalComplete >= 0.85`.

### 2.5 Feature Pillar 5: Cached Upstream `shadcn` Installer + Deterministic TSX Compiler

- **Fast Local `shadcn` Registry Cache (`~/.cache/orion/shadcn/`):** Downloads official `shadcn` components/blocks (`card`, `input`, `button`, `checkbox`, `badge`, `tabs`, `table`, etc.) once, caches verified payloads locally for `<100ms` offline/repeat installs, and writes standard TSX into `src/components/ui/`.
- **Safe File Mutation Guardrails (`memfs` VFS):** Reuses Orion’s verified path-traversal/symlink refusal, `isContentSame` skip, `--dry-run`/`--diff` previews, PostCSS `@theme` CSS updates, and `oxfmt` final formatting.

### 2.6 Feature Pillar 6: Live `orion dev` Watch Mode & Verification (`orion check` + Benchmarks)

- **Live Real-Time Watch (`orion dev` / `--watch`):** Spawns `next dev --turbopack` on `http://localhost:3000` and streams build/HMR readiness cleanly so humans see every iteration paint live in their browser (`Theme` $\rightarrow$ `Card/Layout` $\rightarrow$ `Form` $\rightarrow$ `List`). Non-interactive external agent commands default to clean exit without hanging background servers unless `--watch` is requested.
- **Automated Verification (`orion check`):** Runs `oxlint --type-aware`, `oxfmt --check`, `tsc --noEmit`, and optional headless HTTP/Playwright + `@axe-core` checks.
- **Benchmarks (`bench/`):** Tracks alternating A/B runs (Control raw agent vs. Orion Treatment), `hyperfine` stage timings, token costs, `compile@1`, `e2e@1`, `a11y`, and 10/25/50/100-option batch scaling curves.

---

## 3. Future Ecosystem Horizon (Explicitly Deferred Beyond UI POC)

Orion's Option Adapter & Decision Loop design scales naturally once the UI-only POC passes all benchmarks:

| Future Phase                                             | Planned Ecosystem Additions                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 2: Full-Stack Data, Auth & APIs**                | Re-enable on-demand Drizzle (`@libsql/client` & Neon Postgres), `oRPC` + Scalar `/api/docs`, `Better Auth` (`sys/auth`), runtime `/api/mcp` (`2025-11-25` spec + `.orion/mcp-lock.json`), and Orion's CVE-grounded IDOR/Flight/Proxy security suite (`orion check`).                                                                                                                                                                           |
| **Phase 3: Multimodal Visual Cloning & Multi-Framework** | Feed screenshots/PDFs/mockups directly into **`gemini-decision-2` multimodal input** + Pixel Hex Quantizer to reconstruct complete styled dashboards (`KPIs` + `Charts` + `TanStack Table v9`); add `TanStack Start v1` `WebAdapter`, Turborepo `--monorepo` (`apps/docs` Fumadocs), Cloudflare (`cf`, `vinext`, `Artifacts`, `clef-2` Tailscale/Workers AI), and `BillingAdapter` (`Stripe`, `Polar`, `Dodo`, `Autumn`, `Chapa`, `Paystack`). |
| **Phase 4: Orion Cloud & Enterprise Control Plane**      | Hosted `Orion Guard CI` PR verifier, Managed Decision Gateway + org fine-tuning, Production MCP Blast-Radius Approval Queue, SAML/SCIM, SBOMs, and self-hosted enterprise control planes.                                                                                                                                                                                                                                                      |
