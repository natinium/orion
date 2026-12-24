# Orion — Component Product Requirements Documents (PRDs)

**Document:** `03-component-prds.md` (3 of 5)  
**Version:** `2.0 (Minimal POC Pivot)` · **Date:** December 24, 2026  
**Scope:** UI-Only Proof of Concept (`templates/base`, Per-Lib Option Adapters, AI SDK 7 Decision & Extraction Engine, JSX AST + `shadcn` Compiler, Agent-First CLI / MCP / `orion dev`)

---

## Component PRD 1: Clean-Room Base Template (`templates/base`)

### 1.1 Purpose & Role

Provide a **zero-bloat, zero-custom-boilerplate, standard Next.js `16.5.3` foundation** that builds and runs immediately on `localhost:3000` and serves as a completely neutral, declaratively configurable canvas for Orion’s Decision Engine and calling coding harnesses. _(Existing `templates/next-web` stays untouched in the repo as a separate historical full-stack reference.)_

### 1.2 Functional Requirements

- **C1-FR-1 (Pure Upstream Stack Only):** Ships standard Next.js `16.5.3`, React `19.3.1`, TypeScript `7.1.2` (strict mode + explicit `"types": ["node"]`), Tailwind CSS `4.3.5` (`@tailwindcss/postcss`), `shadcn` `components.json`, `lucide-react`, `clsx`, `tailwind-merge`, `oxlint@1.98.0` (+ `oxlint-tsgolint`), `oxfmt@0.83.0`, and `vitest@5.1.2`.
- **C1-FR-2 (Zero Runtime Lock-In):** Generated apps must import **zero** `@orionstack/*` runtime packages inside `src/`. Every line of code must be idiomatic Next.js/React/Tailwind.
- **C1-FR-3 (Zero Hardcoded Domain or Unused UI):** Contains no `todos` directory, no pre-installed `src/components/ui/*` files, no Drizzle/DB/Better-Auth/oRPC files, and no `@json-render`. `src/app/page.tsx` renders only a minimal clean placeholder (`<main>Orion Base Ready</main>`).
- **C1-FR-4 (Clean Declarative Config & Theme Skeleton):**
  - `src/app/globals.css` contains clean Tailwind v4 `@theme` and `:root`/`.dark` CSS custom property anchors compatible with `shadcn` CLI v4 + PostCSS mutations.
  - `next.config.ts` enables Turbopack cleanly without deprecation warnings.
  - `src/proxy.ts` provides a clean routing/headers-only Next.js `16.5.3` proxy stub (explicitly documenting zero auth logic).
- **C1-FR-5 (Agent Grounding):** Includes `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), and `.mcp.json` pre-configured for `orion mcp`, `shadcn`, and `next-devtools`.
- **C1-FR-6 (Parent-Workspace Isolation):** When initialized inside a directory tree containing an ancestor `pnpm-workspace.yaml`, cleanly isolates child `pnpm install` (e.g., `pnpm-workspace.yaml` `packages: []`).

### 1.3 Non-Goals & Acceptance Criteria

- **Non-Goals:** Database clients, auth sessions, API routers, or pre-built feature UIs inside `templates/base`.
- **Acceptance:** Fresh copy runs `pnpm install && pnpm typecheck && pnpm lint && pnpm build` with **0 errors and 0 Next/BetterAuth warnings**, and `GET http://localhost:3000` returns `200 OK`.

---

## Component PRD 2: Per-Library Option Adapters & Unified Registry (`@orionstack/adapters`)

### 2.1 Purpose & Role

Eliminate manual hardcoded option enums by dynamically reflecting **real, version-accurate options, defaults, and descriptions** directly from installed libraries (`shadcn`, `Tailwind v4`, `TanStack`, `Next.js`, `Zod`) into one normalized `UnifiedOption` format consumable by `gemini-decision-2`.

### 2.2 Functional Requirements

- **C2-FR-1 (Adapter Plugin Interface):** Every library integrates via a single `OptionAdapter` contract (`id`, `packageName`, `extract(ctx): Promise<UnifiedOption[]>`), making adding new libraries trivial without touching core code.
- **C2-FR-2 (Initial POC Adapters):**
  1. **`shadcn` Adapter:** Reads real `shadcn` preset axes (`style`, `base`, `baseColor`, `theme`, `font`, `radius`, `iconLibrary`, `menuColor`) and `ui.shadcn.com/r/` component/variant index (e.g., `Button` variants/sizes, `Badge` variants, installable primitive names).
  2. **`Tailwind v4` Adapter:** Extracts `@theme` token scales (dark/light surface, spacing/gap/padding scales, container widths, border/shadow tokens, flex/grid alignments).
  3. **`TanStack Form` Adapter:** Extracts decidable options (`validationMode`, `canSubmit` gating, field rendering flags) from installed `@tanstack/react-form` `.d.ts` via `ts-morph`.
  4. **`TanStack Table` Adapter:** Extracts decidable `TableOptions` booleans (`enableSorting`, `enableColumnFilters`, `enableGlobalFilter`, `enableRowSelection`, `enableHiding`, etc.) + JSDoc descriptions via `ts-morph` (automatically skipping callbacks and unbounded types).
  5. **`Next.js` Adapter:** Extracts safe decidable `next.config.ts` options via `ts-morph` (explicitly excluding security-sensitive keys like `distDir`).
  6. **`Zod` Universal Adapter:** Reflects any `ZodObject` (such as UI structural grammar schemas) via `z.enum` $\rightarrow$ `choice`, `z.boolean` $\rightarrow$ `boolean`, bounded numeric scales $\rightarrow$ `score`.
- **C2-FR-3 (Google Decisions API Compliance):**
  - All generated question keys MUST match `^[A-Za-z0-9_-]{1,64}$` (using `__` namespace separators, e.g., `shadcn__radius`, **never dots `.`**).
  - Choice questions contain `2–255` options (using `"other"` instead of `"none_of_the_above"` to prevent alphabetical sorting bias); option keys stay within `128` chars.
  - Every question injects full context into `instructions` (since models never read keys) and uses positive phrasing.
- **C2-FR-4 (Dead-Option Prevention Filter):** Supports `supportedKeys` scoping per compiler emitter so a Decision Model is never asked to choose a library flag that Orion's code emitter does not yet wire.
- **C2-FR-5 (2-Tier Option Narrowing):** Before sending options to `gemini-decision-2`, filters by **Task Category** (`theme_layout`, `page_structure`, `region_form`, `region_list`, `region_table`) AND ranks via **`MiniSearch`** (`Top-K <= 35` questions per request) so token spend stays minimal.
- **C2-FR-6 (`orion adapters sync`):** Refreshes cached `.d.ts` / registry option snapshots cleanly when libraries update via `pnpm update`.

### 2.3 Acceptance Criteria

- Zero hardcoded duplicate copies of `shadcn` preset arrays or `TanStack` config enums in Orion source.
- Every extracted question validates cleanly against Google Decisions API key/option constraints (`<= 64` chars, `[A-Za-z0-9_-]+`, `2–255` choices).
- `MiniSearch` returns strictly `<= 35` task-relevant options for `"build a todo list with priorities"`.

---

## Component PRD 3: AI SDK Decision & Extraction Engine (`@orionstack/ai`)

### 3.1 Purpose & Role

Orchestrate **real Vercel AI SDK `7.1.15`** decision and extraction calls (`@ai-sdk/google` + `gemini-decision-2` + `gemini-2.5-flash`) to turn high-level intents into a verified, multi-step UI build loop—with **zero runtime mocks** and **zero redundant internal System 2 chat planners**.

### 3.2 Functional Requirements

- **C3-FR-1 (Real BYOK Provider Resolution):**
  - Accepts `GOOGLE_GENERATIVE_AI_API_KEY` or `GEMINI_API_KEY` seamlessly.
  - Uses `ai@7.1.15` `experimental_decide` targeting `google.decisionModel('gemini-decision-2')` (plus direct `@google/genai` `v1beta/decisions` support if needed for parameter parity; configurable via `ORION_DECISION_MODEL`).
  - **Zero Silent Fake Fallback:** If no API key is configured during an AI decision command, fails loudly with exit code `2` and exact key setup instructions. (`Experimental_DecisionMockModelV4` is restricted strictly to `*.test.ts` unit tests.)
- **C3-FR-2 (Optional Standalone Extraction Helper):**
  - Uses AI SDK `experimental_extract` (`gemini-2.5-flash` on the same Google API key) **ONLY** when run standalone without a calling harness providing free-form strings (`heading`, `placeholder`, `buttonLabel`, `itemFields`).
  - When an external harness (`Claude Code`, `Codex`) passes free-form values directly via CLI JSON/MCP, skips `experimental_extract` completely (`0` text-LLM tokens!).
- **C3-FR-3 (2-Pass Batched Structural JSX Grammar):**
  - **Pass 1 (Macro Layout & Theme):** Single `experimental_decide` call selecting `root_layout`, `outer_surface` (`card` / `bordered-panel` / `plain`), `max_width`, `shadcn` preset + `Tailwind` `@theme` options, `region_count` (`score`), and `region_0..3` types (`header` / `form` / `list` / `table` / `filter-bar` / `footer` / `other`).
  - **Pass 2 (Child Components & Library Options):** Single parallel `experimental_decide` call across all active regions resolving child components (`Input`, `Textarea`, `Select`, `Button`, `Checkbox`, `Badge`, `Tabs`), `react-state` vs `@tanstack/react-form`, `simple-list` vs `@tanstack/react-table`, and reflected options.
- **C3-FR-4 (Bounded Verification & Completion Loop):**
  - Runs up to `maxSteps` (`default: 8`, hard max `10`).
  - After emitting code, executes hard verification (`tsc --noEmit`, `oxlint`, and `HTTP 200` probe if dev server running).
  - Feeds verification state + file tree back into `gemini-decision-2` (`isGoalComplete` `noul` probability + `nextAction` `choice`).
  - **Safety Invariant:** Cannot terminate as `done` unless **all hard deterministic checks pass** (`tsc == 0`, `oxlint == 0`) AND `isGoalComplete >= 0.85` (using `[0, 1]` calibrated thresholds per Gemini Decision 2 docs!).
- **C3-FR-5 (Telemetry Capture):** Records exact per-call `modelId`, `questionCount`, `inputTokens`, `outputTokens` (`0` for decisions), `latencyMs`, `confidence`, and estimated USD cost (`$0` free tier / `$0.10/1M` paid).

### 3.3 Acceptance Criteria

- Successfully builds **3 visibly distinct Todo apps** (minimal light, dense dark priority tracker, warm rounded checklist) from blank `templates/base` using real `gemini-decision-2` API calls.
- Never sends `box` questions; handles Google HTTP `400` / rate-limit errors with clear diagnostics.

---

## Component PRD 4: Deterministic JSX AST & Upstream `shadcn` Compiler (`@orionstack/compiler`)

### 4.1 Purpose & Role

Translate the Decision Engine’s `UiTree` + reflected library options into **pure, clean, zero-lock-in Next.js + `shadcn` + Tailwind v4 TypeScript files** on disk safely.

### 4.2 Functional Requirements

- **C4-FR-1 (Cached Upstream `shadcn` Component Installer):**
  - Fetches real upstream `shadcn` components (`card`, `input`, `button`, `checkbox`, `badge`, `tabs`, `select`, `table`, etc.) and caches verified component files/deps in `~/.cache/orion/shadcn/<style>-<base>/`.
  - Installs ONLY the components referenced by the decided `UiTree` into `src/components/ui/` and ensures required npm deps (e.g., `@radix-ui/*` / `@base-ui/*` / `@tanstack/react-form`) are merged cleanly into `package.json`.
- **C4-FR-2 (Pure React JSX AST Emitter — Zero `json-render`, Zero Custom UI Packs):**
  - Deterministically compiles the decided `UiTree` (`Layout` $\rightarrow$ `Surface` $\rightarrow$ `Regions` $\rightarrow$ `Child Elements`) into standard, readable React TSX inside `src/app/page.tsx` and/or `src/components/*.tsx`.
  - Binds form inputs, submit handlers, toggle checkboxes, delete buttons, and filters cleanly to `useState` (or `@tanstack/react-form` + Zod when decided) with zero orphaned props or unused imports.
- **C4-FR-3 (`@theme` CSS & Config Mutator):**
  - Uses `postcss` to update `@theme` and `:root`/`.dark` tokens in `src/app/globals.css` and updates `components.json` / `next.config.ts` cleanly without corrupting unrelated user styles.
- **C4-FR-4 (`memfs` VFS & Mutation Guardrails):**
  - Composes all edits inside `memfs` first (`--dry-run` and `--diff` work without touching disk).
  - Enforces `assertSafeWritePath` (no `..` traversal, no symlinks), `isContentSame` skip, overwrite prompting / `--overwrite`, and `oxfmt` final formatting.

### 4.3 Acceptance Criteria

- Zero `json-render` imports or `@orionstack/*` runtime imports inside any emitted app file.
- Emitted TSX passes `oxlint --type-aware`, `oxfmt --check`, and `tsc --noEmit` on first compile (`compile@1 == 100%`).

---

## Component PRD 5: Agent-First CLI, MCP Server & Live `orion dev` Runner (`@orionstack/cli`)

### 5.1 Purpose & Role

Serve as the ultra-fast, scriptable entrypoint for **external coding harnesses** (`Claude Code`, `Codex`, `OpenCode`, `Antigravity`, `Pi`) and **human live validation (`orion dev`)**, completely replacing custom Ink TUI code.

### 5.2 Functional Requirements

- **C5-FR-1 (Lean Command Surface):**
  - `orion init [name]` (`--yes`, `--json`, `--dry-run`, `--no-install`) — scaffolds clean `templates/base`.
  - `orion build "<prompt>"` / `orion decide` (`--json`, `--dry-run`, `--watch`, `--fields`, `--labels`) — runs the Decision Loop + JSX AST + `shadcn` compiler.
  - `orion adapters sync` / `orion cli search "<q>"` / `orion schema <id>` — inspects and searches live reflected library options.
  - `orion dev` — spawns `next dev --turbopack` on `http://localhost:3000` (with `--watch` integration during `orion build --watch` so humans see every HMR paint live!).
  - `orion check` (`--json`, `--a11y`, `--e2e`) — runs `oxlint`, `oxfmt --check`, `tsc`, and optional Playwright + `@axe-core` verification.
  - `orion mcp` — starts clean stdio MCP server (`@modelcontextprotocol/sdk`, `2025-11-25` spec, zero stdout noise) exposing `orion_search_options`, `orion_decide_build`, `orion_inspect`, and `orion_check`.
- **C5-FR-2 (Strict Agent I/O Contract):**
  - `stdout` carries ONLY valid JSON when `--json` is enabled; all spinners, timings, and progress go to `stderr`.
  - Injects `AGENT_DISCOVERY_HELP` on `--help` when `detectAgentContext` identifies a coding harness.
  - Non-interactive agent runs NEVER hang waiting for stdin or leave orphaned background `next dev` processes running (explicit `--watch` or `orion dev` only!).
- **C5-FR-3 (Drop Ink TUI & Local Dev Registry Preserved):**
  - Removes `ink@8.0.0`, `App.tsx`, `MiniFallback`, and `SlashPalette` cleanly.
  - Preserves `pnpm dev:registry` (Verdaccio zero-touch local testing) so `npx @orionstack/cli@latest` can always be tested cleanly outside the repo.

### 5.3 Acceptance Criteria

- Zero Ink / React-TUI dependencies in `@orionstack/cli` or `@orionstack/harness`.
- `orion mcp` completes `tools/list` + `orion_search_options` + `orion_decide_build({ dryRun: true })` cleanly over stdio transport.
- `orion dev` boots `localhost:3000` cleanly on Windows and Linux and shuts down child `next dev` processes cleanly on `SIGINT` without orphaned locks.
