# Orion — Master Proof-of-Concept Product Requirements Document (PRD)

**Document:** `04-master-poc-prd.md` (4 of 5)  
**Version:** `2.0 (Minimal UI-Only POC)` · **Date:** December 24, 2026  
**Baseline Repo State:** `main` (`natinium/orion`) · **Target Runtime:** Node `^22.12.0 || ^24.0.0 || >=26.0.0`

---

## 1. Mission & Strategic Objective

Validate—with **real live `gemini-decision-2` API calls**, **real library Option Adapters**, **real upstream `shadcn` components**, and **zero custom UI boilerplates or runtime mocks**—that a Decision-Model-driven CLI & MCP compiler enables external AI coding harnesses (`Claude Code`, `Codex`, `OpenCode`, `Antigravity`, `Pi`) and standalone developers to build, style, and verify real Next.js UI applications faster, cheaper, and more reliably than raw LLM code generation alone.

Everything not strictly required to prove that core thesis is stripped out of this POC so we can validate real-world cost, latency, and visual/functional quality cleanly before investing in Phase 2 (DB/Auth/Backend/Multimodal).

---

## 2. Strict POC Scope Boundary (In vs. Out)

| Category                     | IN POC Scope (Build & Validate Now)                                                                                                                                                                                                         | OUT of POC Scope (Deferred to Phase 2+)                                                                                                                                                                                             |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Target App Scope**         | **UI-Only Next.js `16.5.3` Apps** (in-memory React state Todo app benchmarks with layouts, forms, lists/tables, filters, styles, `@theme` CSS).                                                                                             | Drizzle ORM, `@libsql/client`, Neon Postgres, Better Auth, oRPC, Scalar `/api/docs`, runtime `/api/mcp`. _(Note: existing `templates/next-web` stays preserved untouched on disk as archival reference.)_                           |
| **Base Template**            | **`templates/base`:** Pure standard Next.js `16.5.3` + React `19.3.1` + Tailwind v4 + `shadcn` `components.json` + `oxlint`/`oxfmt`/`vitest` + `AGENTS.md`/`.mcp.json`. Zero `@orionstack/*` runtime deps.                                  | Custom Orion UI packs (`packs/*`), `@orionstack/next` runtime imports inside generated POC apps, `@json-render/*`.                                                                                                                  |
| **Option Discovery**         | **Per-Library Option Adapters (`@orionstack/adapters`):** Reads real options from `shadcn`, `Tailwind v4`, `@tanstack/react-form`, `@tanstack/react-table`, `Next.js`, and `Zod` + 2-Tier `MiniSearch` narrowing (`<= 35` questions/pass).  | Manual hardcoded shadow enums inside Orion.                                                                                                                                                                                         |
| **AI & Decision Models**     | **Vercel AI SDK `7.1.15` + `@ai-sdk/google`:** Real `gemini-decision-2` (`experimental_decide`, BYOK Free Tier `200 RPM` / Paid `$0.10/1M` input, `0` output tokens) + `gemini-2.5-flash` (`experimental_extract` ONLY in standalone mode). | Custom internal System-2 chat LLM, local Ollama / Cloudflare `clef-2` Tailscale integration, multimodal screenshot-to-dashboard (`image/*` inputs). _(Test-only `Experimental_DecisionMockModelV4` stays strictly in `*.test.ts`.)_ |
| **UI Generation Engine**     | **2-Pass Batched Structural Grammar** + Deterministic JSX AST Emitter (`ts-morph` + `oxfmt`) + Cached Upstream `shadcn` Installer (`~/.cache/orion/shadcn/`) + PostCSS `@theme` updater.                                                    | 1-node-at-a-time sequential DOM API loops, custom runtime UI renderers.                                                                                                                                                             |
| **Operator Surface & Watch** | **Agent-First CLI (`--json`, `--dry-run`) + Stdio `orion mcp`** (`2025-11-25`) + **`orion dev` / `--watch`** spawning `next dev --turbopack` on `http://localhost:3000` for real-time human visual observation.                             | Custom Ink TUI (`ink@8.0.0`, `App.tsx`, `MiniFallback`), `TanStack Start`, Turborepo `--monorepo`, Cloudflare `cf` / `vinext`, Billing plugins.                                                                                     |
| **Testing & Benchmarks**     | `orion check` (`oxlint`, `oxfmt --check`, `tsc --noEmit`, HTTP `200` probe, Playwright Todo CRUD + `@axe-core` WCAG) + Alternating A/B `bench/` harness + Verdaccio `pnpm dev:registry`.                                                    | Hosted `Orion Guard CI` SaaS, public npm publish (`release.yml` stays dry-run until post-POC decision).                                                                                                                             |

---

## 3. Core End-to-End User & Agent Journeys

### 3.1 Journey A: External Harness (`Claude Code` / `Codex` / `OpenCode`) Building an App

1. Developer opens Claude Code in a folder initialized with `orion init my-app` (containing `templates/base`, `AGENTS.md`, `CLAUDE.md`, `.mcp.json`).
2. User prompts: _"Build a clean dark Todo app with a centered card, an input with a Send button, priority badges, and filter tabs."_
3. Claude Code reads `AGENTS.md` / `.mcp.json` and drives Orion via `orion mcp` (`orion_decide_build`) or `orion build --json`, passing **free-form domain context** it synthesized (`entity: "todo"`, `heading: "Tasks"`, `placeholder: "Add a todo..."`, `submitLabel: "Send"`, `fields: [{ name: "title", type: "text" }, { name: "priority", type: "enum", values: ["low","med","high"] }]`).
4. Because caller provided the free-form payload, Orion **skips `experimental_extract`** (`0` text-LLM tokens!) and runs:
   - **Option Narrowing:** Category filter + `MiniSearch` selects `<= 35` relevant reflected options from `shadcn`, `Tailwind v4`, and `TanStack`.
   - **Pass 1 (`gemini-decision-2`):** Decides macro layout (`centered` + `card` + `maxWidth: md` + `dark` + `shadcn` `style`/`radius`/`font` + regions `[form, filter-tabs, list]`).
   - **Pass 2 (`gemini-decision-2`):** Decides child primitives and library flags across those regions (`inline-row` form, `<Input>`, `<Button>` variant, `divider-rows` list, `<Checkbox>` toggle, `<Badge>` priority variant, delete button, empty state, `react-state` vs `tanstack-form`).
   - **Deterministic Emit + Verify:** Installs required `shadcn` primitives from cache/upstream, updates `globals.css` `@theme`, writes clean pure TSX into `src/app/page.tsx` + `src/components/`, formats via `oxfmt`, runs `tsc --noEmit` + `oxlint`, and returns `{ ok: true, files, usage, latencyMs }`.
5. Claude Code inspects the clean TSX and directly adds any bespoke follow-up behavior requested by the user.

### 3.2 Journey B: Standalone Human Live Validation (`orion build --watch`)

1. Developer sets `GOOGLE_GENERATIVE_AI_API_KEY` (or `GEMINI_API_KEY`) in shell, initializes a clean app (`orion init my-todo`), `cd my-todo`, and runs:
   `orion build "Build a minimal warm Apple-style Todo checklist with priorities" --watch`
2. `orion dev` immediately spawns `next dev --turbopack` on `http://localhost:3000`.
3. Orion uses `gemini-2.5-flash` (`experimental_extract`) to pull the minimal free-form labels/fields, then executes the bounded `gemini-decision-2` loop step by step:
   - Developer watches the browser **live via HMR** as `@theme` styles flip, the centered Card shell appears, the Form mounts, and the Todo checklist populates!
4. Loop stops only when `tsc == 0`, `oxlint == 0`, `GET http://localhost:3000` returns `200`, and `gemini-decision-2` scores `isGoalComplete >= 0.85`.

---

## 4. Consolidated POC Requirements

### 4.1 Functional Requirements

- **POC-FR-1 (Pure `templates/base`):** `orion init` copies a zero-bloat Next.js `16.5.3` base with zero pre-installed UI widgets, zero `todos`, zero `@orionstack/*` runtime imports, and clean parent-workspace isolation.
- **POC-FR-2 (Per-Library Adapters):** `shadcn`, `Tailwind v4`, `TanStack Form`, `TanStack Table`, `Next.js`, and `Zod` adapters extract live options using `[A-Za-z0-9_-]{1,64}` keys (`__` separator), filtered by `supportedKeys` and narrowed by `MiniSearch` to `<= 35` questions per request.
- **POC-FR-3 (Real AI SDK Decision Engine):** Uses `ai@7.1.15` `experimental_decide` with `google.decisionModel('gemini-decision-2')` (plus optional `gemini-2.5-flash` `experimental_extract` when standalone), calibrated to `[0, 1]` bounds, positive phrasing, `"other"` catch-alls, and `0` output tokens on decisions. Fails loudly (`exit 2`) if no API key is present during AI calls; zero runtime mock fallbacks.
- **POC-FR-4 (2-Pass JSX AST & Cached `shadcn` Compiler):** Compiles `UiTree` into clean, standard React TSX using cached upstream `shadcn` components (`~/.cache/orion/shadcn/`), `postcss` `@theme` updates, `memfs` VFS guardrails, and `oxfmt`. Zero `json-render`.
- **POC-FR-5 (Bounded Verification Loop):** Hard-capped at `maxSteps <= 10`. Feeds `tsc`, `oxlint`, and `HTTP 200` errors back into the next iteration; forbids `done` until all hard checks pass AND `isGoalComplete >= 0.85`.
- **POC-FR-6 (Lean Agent CLI, MCP & Live `orion dev`):** Strips Ink TUI; supports `--json` (`stdout` data / `stderr` logs), `--dry-run`, `--diff`, `--overwrite`, `orion adapters sync`, `orion cli search`, `orion schema`, `orion check`, `orion mcp` (`2025-11-25` stdio), and `orion dev` / `--watch`.

### 4.2 Non-Functional Requirements

- **POC-NFR-1 (Cross-Platform Stability):** Passes cleanly on `ubuntu-latest` CI and works seamlessly on Windows 11 PowerShell via `pnpm dev:registry` (zero global `~/.npmrc` mutation).
- **POC-NFR-2 (Strict Code & Dependency Hygiene):** Zero unauthorized third-party attributions; `oxlint --type-aware`, `oxfmt --check`, `tsc --noEmit`, `knip`, and `>= 85%` Vitest unit coverage (using `MockDecisionModelV4` strictly inside `*.test.ts` code-path tests!).
- **POC-NFR-3 (No Orphaned Processes):** `--watch` / `orion dev` cleanly terminates `next dev` child trees on `SIGINT`/`SIGTERM` and never spawns inside non-interactive agent calls unless explicitly flagged.

---

## 5. POC Exit Criteria (Go / No-Go Gate Before Phase 2)

This UI-Only POC is declared **VALIDATED** only when all 5 objective gates pass:

1. **Clean Base Verified:** `templates/base` builds with `0` warnings, `0` `@orionstack/*` runtime imports, `0` `json-render` refs, and `0` Ink dependencies in `@orionstack/cli`/`@orionstack/harness`.
2. **Real Option Adapter Verified:** `orion adapters sync` dynamically extracts valid `[A-Za-z0-9_-]{1,64}` options from `shadcn`, `Tailwind v4`, `TanStack`, and `Next.js` without manual shadow enum duplication.
3. **3-Style Real `gemini-decision-2` Todo Proof:** Running the POC against 3 distinct prompts (_Minimal Apple Light_, _Dense Dark Priority Tracker_, _Warm Rounded Checklist_) using a real Google API key builds 3 visually distinct, working Todo apps from blank `templates/base`—each passing `tsc == 0`, `oxlint == 0`, `next build == 0`, Playwright functional Todo CRUD (add, toggle, delete, filter), and `@axe-core` (`0` critical/serious WCAG errors).
4. **Alternating A/B Benchmark Committed:** Real measurements ($N \ge 5$ runs, Control raw agent vs. Orion Treatment) committed in `bench/results/poc-ab.json` showing wall-clock time, input/output token counts, real USD cost (`$0` Free Tier / Paid Tier estimate), `compile@1`, `e2e@1`, plus the `10 / 25 / 50 / 100`-option single-pass latency scaling curve.
5. **External Agent Interop Verified:** `orion mcp` + `orion build --json --dry-run` verified end-to-end with zero interactive hangs.
