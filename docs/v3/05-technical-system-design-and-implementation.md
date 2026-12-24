# Orion — Technical System Design & Implementation Document (POC v2.0)

**Document:** `05-technical-system-design-and-implementation.md` (5 of 5)  
**Version:** `2.0 (Minimal UI-Only POC)` · **Date:** December 24, 2026  
**Target Repo:** `https://github.com/natinium/orion` · **Node Engine:** `^22.12.0 || ^24.0.0 || >=26.0.0`

---

## 1. Repository Migration Map (From Current `main` to Lean POC)

Rather than starting from zero, we surgically refactor our verified `main` workspace:

| Current Workspace Item                                    | POC Action                                                                                                                                                                                                                                                                                                                                                    | Rationale                                                                     |
| :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------- |
| `packages/core`                                           | **KEEP & TRIM:** Keep `OrionError`, `Result`, `EXIT_CODES`, `PINNED_VERSIONS` (add `@ai-sdk/google`), `detectAgentContext` (`19` harnesses), `DecisionQuestion` (remove `box` on Google tier).                                                                                                                                                                | Clean zero-dep contract layer.                                                |
| `packages/registry` $\rightarrow$ **`packages/adapters`** | **REFACTOR:** Replace manual `feature.crud` / `ui.table` / `ui.card` shadow enums with **Per-Library Option Adapters** (`shadcn`, `tailwind`, `tanstack-form`, `tanstack-table`, `nextjs`, `zod`) + Unified Option IR + `MiniSearch` 2-Tier Narrowing.                                                                                                        | Zero manual shadow enums; reflects real installed libraries directly.         |
| `packages/ai`                                             | **REFACTOR:** Remove `blueprint-agent.ts` (redundant System 2) & `@json-render/*`. Implement real `@ai-sdk/google` (`gemini-decision-2` `experimental_decide` + standalone `gemini-2.5-flash` `experimental_extract`), **2-Pass Batched Structural Grammar**, and **Bounded Decision Loop** (`maxSteps <= 10`). Zero silent mock/heuristic runtime fallbacks. | Core AI moat: pure AI SDK 7 + Google Decisions API.                           |
| `packages/compiler`                                       | **REFACTOR:** Keep `memfs` VFS, `assertSafeWritePath`, `isContentSame`, `--dry-run`/`--diff`, `postcss` `@theme` mutator, and `oxfmt`. Add **`ShadcnRegistryCache`** (`~/.cache/orion/shadcn/`) + **`JsxTreeEmitter`** (`ts-morph` -> clean standard React TSX). Remove custom Orion UI pack templates.                                                       | Zero custom UI packs; real upstream `shadcn` + pure TSX.                      |
| `packages/harness`                                        | **STRIP & REFOCUS:** **Delete** `src/tui/*` (`App.tsx`, `SlashPalette`, `InteractiveCards`, `MiniFallback`) and **remove `ink@8.0.0`**. Keep headless orchestrator, **`orion mcp`** (stdio `2025-11-25`), and add **`DevServerSupervisor`** (`next dev --turbopack` watch + HTTP `200` probe).                                                                | External harnesses replace custom TUI; `orion dev` gives real-time HMR watch. |
| `packages/cli`                                            | **SIMPLIFY:** Wire `init`, `build` (alias `loop`), `decide`, `adapters sync`, `cli search`, `schema`, `dev`, `check`, `mcp` (`stdout` JSON / `stderr` logs).                                                                                                                                                                                                  | Clean `cf`-grade agent CLI.                                                   |
| `packages/security` & `packages/testing`                  | **KEEP & SCOPED:** Keep `oxlint`/`oxfmt`/`tsc`/dep-audit checks (`orion check` checks UI/TS/a11y cleanly on `templates/base`); keep `Experimental_DecisionMockModelV4` strictly inside `*.test.ts` unit tests only.                                                                                                                                           | Preserves CI `$0` unit testing without runtime mocks.                         |
| `templates/base`                                          | **NEW:** Clean-room Next.js `16.5.3` + React `19.3.1` + Tailwind v4 + `shadcn` `components.json` + `AGENTS.md`/`CLAUDE.md`/`.mcp.json` (zero `@orionstack/*` runtime deps, zero `todos`, zero `json-render`).                                                                                                                                                 | Real, eject-free generated apps.                                              |
| `templates/next-web` & `packages/next`                    | **KEEP ARCHIVED IN PLACE:** Preserved untouched on disk as Phase 2 full-stack reference (`Drizzle`/`Better Auth`/`oRPC`/`Scalar`). Exclude from active POC compiler copy path.                                                                                                                                                                                | Zero lost prior engineering work.                                             |

---

## 2. Package Architecture & Data Flow

```text
  CALLER HARNESS (Claude Code / Codex / OpenCode)  ──OR──  STANDALONE HUMAN (`orion build --watch`)
                 │                                                      │
                 │ passes Prompt + FreeformSpec (JSON/CLI)              │ calls `gemini-2.5-flash`
                 └──────────────────────────┬───────────────────────────┘ (`experimental_extract`)
                                            ▼
                         ┌─────────────────────────────────────┐
                         │  @orionstack/cli + harness          │
                         │  (init, build, decide, dev, mcp)    │
                         └──────────────────┬──────────────────┘
                                            │
         ┌──────────────────────────────────┼──────────────────────────────────┐
         ▼                                  ▼                                  ▼
┌─────────────────────┐          ┌─────────────────────┐            ┌──────────────────────┐
│@orionstack/adapters │          │   @orionstack/ai    │            │@orionstack/compiler  │
│• Per-Lib Extractors │─Top-K<=35│• gemini-decision-2  │─UiTree IR─►│• ShadcnRegistryCache │
│  (shadcn, tailwind, │ options  │  (`experimental_    │ + Options  │• JsxTreeEmitter      │
│   tanstack, next,   │─────────►│   decide`, 2-Pass)  │───────────►│• PostCSS @theme      │
│   zod)              │          │• Bounded Loop       │            │• memfs VFS + oxfmt   │
└─────────────────────┘          │  + Hard Verify Gate │            └──────────┬───────────┘
                                 └──────────▲──────────┘                       │
                                            │ tsc / oxlint / HTTP 200          ▼
                                            └───────────────────────  `my-app/` (`templates/base`)
                                                                      (`next dev --turbopack`)
```

---

## 3. Detailed Subsystem Specifications

### 3.1 Clean-Room Base (`templates/base`)

Every file in `templates/base` is pure upstream Next.js `16.5.3` + Tailwind CSS `4.3.5` + `shadcn`:

```text
templates/base/
├── package.json            # next@16.5.3, react@19.3.1, react-dom@19.3.1, tailwindcss@4.3.5, @tailwindcss/postcss@4.3.5,
│                           # lucide-react, clsx, tailwind-merge, class-variance-authority, oxlint, oxlint-tsgolint, oxfmt, vitest
├── next.config.ts          # Standard Next 16.5 config (no warnings, clean Turbopack)
├── components.json         # Standard shadcn CLI v4 config (style, rsc: true, tsx: true, tailwind css path, aliases)
├── tsconfig.json           # strict: true, paths: { "@/*": ["./src/*"] }, types: ["node"]
├── .oxlintrc.json          # Oxlint type-aware rules
├── .oxfmtrc.json
├── AGENTS.md               # Agent guidance pointing to `orion mcp` and `orion build --json`
├── CLAUDE.md               # `@AGENTS.md`
├── .mcp.json               # `orion mcp`, `shadcn`, `next-devtools`
└── src/
    ├── proxy.ts            # Next.js 16.5 routing-only proxy stub (explicitly zero auth)
    ├── lib/
    │   └── utils.ts        # Standard shadcn `cn(...inputs)` helper (`clsx` + `tailwind-merge`)
    └── app/
        ├── globals.css     # `@import "tailwindcss";` + standard Tailwind v4 `@theme inline` & `:root`/`.dark` tokens
        ├── layout.tsx      # RootLayout with Google Font (`Geist` / `Inter` selectable) + dark/light class hook
        └── page.tsx        # Minimal blank starter `<main>` ready for Decision Loop replacement
```

_Note on Parent-Workspace Isolation:_ Kept from Task 08 — if `orion init` runs inside an existing `pnpm-workspace.yaml` tree, write `pnpm-workspace.yaml` (`packages: []`) in the generated app so `pnpm install` never hijacks the parent workspace.

---

### 3.2 Per-Library Option Adapters (`@orionstack/adapters`)

#### Core Contract (`src/types.ts`)

```ts
export type OptionKind = "boolean" | "choice" | "score";

export interface UnifiedOption {
  /** Strictly matches Google Decisions API regex: ^[A-Za-z0-9_-]{1,64}$ (uses `__` separator) */
  readonly key: string;
  readonly library:
    | "shadcn"
    | "tailwind"
    | "tanstack-form"
    | "tanstack-table"
    | "nextjs"
    | "grammar";
  readonly libraryVersion: string;
  readonly category:
    | "theme_layout"
    | "page_structure"
    | "region_form"
    | "region_list"
    | "region_table";
  readonly kind: OptionKind;
  readonly instructions: string; // Full context (extracted JSDoc / schema desc)
  readonly criteria?: Record<string, string> | string[]; // `choice`: 2..255 map; `score`: 2..255 array; `boolean`: optional {true, false}
  readonly defaultValue: unknown;
  readonly compilerSupported: boolean; // Dead-option shield: true ONLY if JsxTreeEmitter/CSS mutator handles it
}

export interface OptionAdapter {
  readonly id: string;
  extract(projectRoot: string): Promise<UnifiedOption[]>;
}
```

#### Concrete Extraction Mechanics (Zero Manual Shadow Enums!)

1. **`shadcn` Adapter (`src/adapters/shadcn.ts`):**
   - Reads `components.json` + local/cached `shadcn` registry index (`~/.cache/orion/shadcn/index.json` fetched from `ui.shadcn.com/r/` or `shadcn` package exports) + installed `shadcn` preset metadata.
   - Extracts real preset axes (`shadcn__style`, `shadcn__base`, `shadcn__baseColor`, `shadcn__theme`, `shadcn__font`, `shadcn__radius`, `shadcn__iconLibrary`, `shadcn__menuColor`) + component variants (e.g., `shadcn__button_variant` extracted directly from `cva` variants in `button` registry JSON, `shadcn__badge_variant` from `badge`!).
2. **`Tailwind v4` Adapter (`src/adapters/tailwind.ts`):**
   - Parses `src/app/globals.css` (`postcss`) and `tailwindcss` v4 theme tokens (`--radius-*`, `--spacing-*`, container widths, dark/light surface modes, layout flex/grid utilities).
3. **`TanStack Form` & `TanStack Table` Adapters (`src/adapters/tanstack.ts`):**
   - Locates installed `node_modules/@tanstack/react-form` and `node_modules/@tanstack/react-table` `.d.ts` files (resolving package entry safely on Windows/Linux—never relying on forbidden `/package.json` subpaths!).
   - Uses `ts-morph` to inspect `FormOptions` and `TableOptions` interfaces: extracts `boolean` properties and finite string/number literal unions (`<= 32` members) along with their **real JSDoc comments** into `UnifiedOption` objects, skipping callbacks (`on*`, `get*`) and unbounded types, and marking `compilerSupported: true` for keys wired in `JsxTreeEmitter`.
4. **`Zod` Universal Flattener (`src/adapters/zod-reflector.ts`):**
   - `zodSchemaToQuestions(schema, prefix)`: converts `z.enum` $\rightarrow$ `choice`, `z.boolean` $\rightarrow$ `boolean`, bounded `z.number` $\rightarrow$ `score`, sanitizing keys to `[A-Za-z0-9_-]{1,64}` (`__`), and `questionsAnswersToTypedObject()` reconstructs and validates through `.parse()`.
5. **2-Tier Option Narrowing (`src/narrow.ts`):**
   - **Tier 1 (Category Filter):** Filters `UnifiedOption[]` strictly to `compilerSupported === true` AND matching the current pass category (`theme_layout` / `page_structure` / `region_*`).
   - **Tier 2 (`MiniSearch`):** Ranks options against the prompt/region description and slices strictly to **`<= 35` questions per request** (plus always keeping core structural anchors like `isGoalComplete` / `root_layout`).

---

### 3.3 AI SDK Decision & Extraction Engine (`@orionstack/ai`)

#### Provider Resolution (`src/resolve-google.ts`)

- Reads `GOOGLE_GENERATIVE_AI_API_KEY` **or** `GEMINI_API_KEY` (maps cleanly so either env var works).
- If missing during an AI decision/extract call: throws `OrionError("MISSING_API_KEY", ..., exitCode: 2)` — **no silent fake heuristics**.
- Creates explicit `@ai-sdk/google` provider (`createGoogleGenerativeAI({ apiKey })`):
  - Decision Model: `google.decisionModel(process.env.ORION_DECISION_MODEL || "gemini-decision-2")` (`experimental_decide`).
  - _(Verification fallback noted for implementation: on Day 1, validate `@ai-sdk/google`'s `decisionModel('gemini-decision-2')` directly against live `v1beta/decisions`; if `@ai-sdk/google` exhibits any transport mismatch vs Google's `@google/genai` `v1beta/decisions` REST contract (`type: "noul"`, `input`, `questions`), implement a 40-line `DecisionModelV4` wrapper in `@orionstack/ai` backed by `@google/genai` so `ai`'s `experimental_decide` API stays 100% intact!)_
  - Standalone Extractor: `google(process.env.ORION_EXTRACT_MODEL || "gemini-2.5-flash")` used via AI SDK `experimental_extract` **ONLY** when caller didn't pass freeform values (`FreeformUiSpec`).

#### `FreeformUiSpec` (Supplied by Caller Harness OR `experimental_extract`)

```ts
export const FreeformUiSpecSchema = z.object({
  appTitle: z.string(),
  entityName: z.string(), // e.g. "todo"
  heading: z.string(), // e.g. "Tasks"
  subtitle: z.string().optional(),
  inputPlaceholder: z.string(), // e.g. "Add a new todo..."
  submitLabel: z.string(), // e.g. "Send"
  emptyStateText: z.string(), // e.g. "No tasks yet."
  fields: z
    .array(
      z.object({
        name: z.string(),
        label: z.string(),
        kind: z.enum(["text", "boolean", "enum"]),
        enumValues: z.array(z.string()).optional(),
      }),
    )
    .min(1),
  filterLabels: z.array(z.string()).optional(), // e.g. ["All", "Active", "Completed"]
});
```

#### 2-Pass Batched Structural Grammar & Bounded Loop (`src/decision-loop.ts`)

1. **Pass 1 (`Macro Layout, Theme & Regions` — 1 `experimental_decide` call):**
   - Shared `state`: JSON summary of `prompt`, `FreeformUiSpec`, and current `files[]`.
   - Questions: Reflected `shadcn__style`, `shadcn__baseColor`, `shadcn__radius`, `shadcn__font`, `tailwind__mode`, `tailwind__max_width`, `tailwind__padding`, `layout__root_shell` (`centered_card` | `top_stack` | `split_panel` | `sidebar`), `layout__outer_surface` (`card` | `bordered_panel` | `plain`), `layout__has_header` (`boolean`), `layout__region_count` (`score` 1..4), `layout__region_0`..`layout__region_3` (`choice`: `header` | `form` | `list` | `table` | `filter_tabs` | `stats_bar` | `other`).
2. **Pass 2 (`Child Components & Library Options` — 1 parallel `experimental_decide` call):**
   - Evaluates ONLY the child & library options for the regions actually selected in Pass 1 (`MiniSearch`-narrowed `<= 35` questions):
     - If `form` active: `form__engine` (`react_state` | `tanstack_form`), `form__layout` (`inline_row` | `stacked_col`), `form__input_kind` (`input` | `textarea`), `form__has_priority_select` (`boolean`), `form__submit_variant` (reflected `shadcn` `Button` variants), `form__validation_mode` (reflected `TanStack Form` option).
     - If `list` or `table` active: `list__item_style` (`divider_rows` | `mini_cards`), `list__has_checkbox` (`boolean`), `list__has_delete_btn` (`boolean`), `list__has_priority_badge` (`boolean`), `list__badge_variant` (reflected `shadcn` `Badge` variants), `list__has_empty_state` (`boolean`), plus reflected `TanStack Table` options (`table__enableSorting`, `table__enableGlobalFilter`, etc.) if `table` selected!
3. **Pass 3 (`Deterministic Compile` + `Hard Verification` + `Completion Gate`):**
   - Compiles `UiTree` into `src/app/page.tsx` + `src/components/*.tsx`, updates `globals.css` `@theme`, installs required `shadcn` primitives.
   - Executes: `oxlint --type-aware`, `tsc --noEmit`, and (if `--watch` dev server running) `GET http://localhost:3000` (`status === 200` & no `__next_error__` overlay!).
   - Feeds verification output into final `gemini-decision-2` gate (`is_goal_complete` `noul` probability + `next_step` `choice` if errors remain; `maxSteps <= 10`). **Loop exits `done` ONLY when `tsc == 0 && oxlint == 0 && (!watch || http200) && is_goal_complete >= 0.85`.**

---

### 3.4 Deterministic JSX AST & Cached `shadcn` Compiler (`@orionstack/compiler`)

1. **`ShadcnRegistryCache` (`src/shadcn-cache.ts`):**
   - Maps decided `UiTree` nodes to exact upstream `shadcn` primitives (`card`, `input`, `button`, `checkbox`, `badge`, `tabs`, `select`, `table`).
   - Looks up `~/.cache/orion/shadcn/<style>-<base>/<component>.json`. On cache miss, fetches official `https://ui.shadcn.com/r/styles/<style>/<component>.json` (or invokes `shadcn add --yes --silent` into cache/project), caches payload locally, copies clean component `.tsx` into `src/components/ui/`, and ensures required packages (`@radix-ui/react-*` / `@tanstack/react-form` / `@tanstack/react-table`) exist in `package.json` (installing cleanly via `pnpm install` if missing!).
2. **`JsxTreeEmitter` (`src/jsx-emitter.ts`):**
   - Takes `(FreeformUiSpec, Pass1Answers, Pass2Answers)` and builds clean, standard React TSX (`ts-morph` + `oxfmt`):
     - Emits `"use client"` directly on the interactive Todo client component (`src/components/todo-workspace.tsx`), imported cleanly by Server Component `src/app/page.tsx`!
     - If `form__engine === "tanstack_form"`, emits real `useForm` from `@tanstack/react-form` + Zod v4 validation wrapping `shadcn` `<Input>`, `<Select>`, and `<Button>`; if `react_state`, emits clean typed `useState` + `onSubmit`.
     - Wires priority `<Badge>`, `<Checkbox>` completion toggle, `<Tabs>` filter (`All | Active | Completed`), delete item action, and empty state cleanly with zero unused imports!
3. **`PostCSS @theme` Mutator (`src/ast/css-vars.ts`):**
   - Applies Pass 1's decided `shadcn` preset theme variables & Tailwind v4 `@theme` radius/font/dark-light tokens cleanly into `src/app/globals.css` and `components.json`.

---

### 3.5 Live `orion dev` Supervisor & Agent CLI / MCP (`@orionstack/harness` + `@orionstack/cli`)

- **`DevServerSupervisor` (`packages/harness/src/dev-server.ts`):**
  - Spawns `pnpm dev` (`next dev --turbopack --port <port>`) via `child_process.spawn` with clean process-group teardown (`taskkill /pid /t /f` on Windows, negative PID group kill on POSIX) on `SIGINT` / `SIGTERM`.
  - Polls `GET http://127.0.0.1:<port>` until `200 OK` (and provides `probeRouteHealth()` checking HTTP `200` + absence of Next.js build error overlays during loop steps!).
- **CLI Commands (`packages/cli`):**
  - `orion init [name]` (`--yes`, `--json`, `--dry-run`, `--no-install`) — scaffolds clean `templates/base`.
  - `orion build "<prompt>"` (or `orion build --spec <file.json>`) — runs Option Narrowing $\rightarrow$ Decision Loop $\rightarrow$ JSX/shadcn Compile $\rightarrow$ Hard Verify (`--watch` boots `orion dev` first so human sees HMR steps live; `--json` prints strict structured telemetry on `stdout`).
  - `orion adapters sync` / `orion cli search "<q>"` / `orion schema <key>` — manages/queries reflected library options.
  - `orion dev` — standalone live server launcher.
  - `orion check` (`--json`, `--e2e`, `--a11y`) — runs `oxlint`, `oxfmt --check`, `tsc --noEmit`, and optional Playwright + `@axe-core` audit.
  - `orion mcp` — stdio MCP server (`orion_search_options`, `orion_decide_build`, `orion_inspect`, `orion_check`) with zero `stdout` noise.

---

## 4. Implementation Sprint Plan (Tasks 10A, 10B, 10C)

To keep every PR clean, fast to review, and green on CI:

### Task 10A — Clean Pivot: Remove TUI Bloat + Add `templates/base` + Build `@orionstack/adapters`

- **Scope:**
  1. Remove `ink@8.0.0`, `ink-testing-library`, `packages/harness/src/tui/*`, `packages/ai/src/planner/blueprint-agent.ts`, `@json-render/*`, and runtime fake heuristics. Keep `templates/next-web` cleanly parked untouched.
  2. Create `templates/base` (pure standard Next.js `16.5.3` + Tailwind v4 + `shadcn` `components.json` + `AGENTS.md`/`CLAUDE.md`/`.mcp.json`, parent-workspace isolation, `0` `@orionstack/*` runtime imports, `0` warnings).
  3. Build `@orionstack/adapters` (replacing manual `registry` capability enums) with Per-Lib Option Adapters (`shadcn`, `tailwind`, `tanstack-form`, `tanstack-table`, `nextjs`, `zod`), Google `[A-Za-z0-9_-]{1,64}` key sanitization, `supportedKeys` filter, `MiniSearch` 2-Tier Narrowing, and `pnpm build` / `knip` / unit tests green!

### Task 10B — Real AI SDK Google `gemini-decision-2` Engine + JSX/Cached-`shadcn` Compiler + Loop + `orion dev`

- **Scope:**
  1. Install `@ai-sdk/google` (matching `ai@7.1.15`; validate `gemini-decision-2` endpoint parity, adding direct `@google/genai` `v1beta/decisions` `DecisionModelV4` fallback wrapper if needed) + wire `experimental_extract` (`gemini-2.5-flash`) for standalone use.
  2. Implement `ShadcnRegistryCache`, `JsxTreeEmitter` (`useState` + `@tanstack/react-form` + `@tanstack/react-table` + `shadcn` composition), and PostCSS `@theme` updater.
  3. Implement 2-Pass Batched Decision Loop + `DevServerSupervisor` (`orion dev` / `--watch`) + `orion build`, `orion adapters sync`, `orion mcp` tools.
  4. Keep CI `$0` via unit tests using `Experimental_DecisionMockModelV4` strictly inside `*.test.ts` + `cli-scaffold-e2e` using deterministic flags!

### Task 10C — Live `gemini-decision-2` Todo Proof-of-Work & Alternating A/B Benchmark

- **Scope:**
  1. Execute `bench/run-live-poc-bench.mjs` locally/manually with real `GOOGLE_GENERATIVE_AI_API_KEY` / `GEMINI_API_KEY`:
     - **3-Style Todo Proof:** _Minimal Apple Light_, _Dense Dark Priority Tracker_, _Warm Rounded Checklist_ built from blank `templates/base` — verifying `tsc == 0`, `oxlint == 0`, `next build == 0`, Playwright Todo CRUD (add, toggle, delete, filter), and `@axe-core` WCAG (`0` critical/serious).
     - **Decision Scaling Curve:** `10 / 25 / 50 / 100` reflected options in 1 pass.
     - **Alternating A/B Eval ($N \ge 5$):** Control (raw LLM coding) vs. Orion Treatment (`gemini-decision-2` + Option Adapters).
  2. Commit raw JSON artifacts to `bench/results/poc-ab.json` & `bench/results/poc-scaling.json` and review real data before launching Phase 2!
