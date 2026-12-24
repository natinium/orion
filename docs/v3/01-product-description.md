# Orion — Product Description, Vision & Benchmark Charter

**Document:** `01-product-description.md` (1 of 5)  
**Version:** `2.0 (Minimal POC Pivot)` · **Date:** December 24, 2026  
**Scope:** UI-Only Proof of Concept (Next.js `16.5.3` + Tailwind CSS v4 + `shadcn/ui` + Vercel AI SDK `7.x` + Google `gemini-decision-2`)

---

## 1. Executive Summary

**Orion** (`@orionstack/*`) is a **Decision-Model-Powered CLI & MCP Tool** that plugs into existing AI coding harnesses—such as **Claude Code**, **OpenAI Codex**, **OpenCode**, **Antigravity**, **DeepSeek Harness**, **Pi**, and **Cursor**—and enables them to assemble, style, and verify real, production-grade TypeScript Next.js UIs at warp speed and a fraction of standard LLM token cost.

Instead of competing with frontier coding harnesses by building another human terminal UI, or replacing them with a rigid boilerplate generator, Orion acts as their **deterministic configuration brain and JSX AST compiler**. It reflects live options directly from installed libraries (`shadcn/ui`, `Tailwind CSS v4`, `TanStack`, `Next.js`), delegates hundreds of closed-ended layout and styling choices to **non-autoregressive Decision Models** (`experimental_decide` via `gemini-decision-2` in AI SDK 7), and emits **100% standard, readable, idiomatic React/TypeScript code** onto a clean, zero-bloat Next.js base (`templates/base`)—while running a live dev server (`orion dev`) so developers see every architectural step materialize in real time.

---

## 2. The Problem

Modern AI-assisted frontend development suffers from **three compounding structural inefficiencies**:

1. **Frontier LLMs Burn Massive Time & Money on Closed-Ended Choices:**
   When you ask Claude Code, Codex, or Cursor to _"build a clean dark Todo app with a centered card, form, and priority list"_, a frontier autoregressive LLM spends **tens of thousands of output tokens and 30–120 seconds** repeatedly writing boilerplate `shadcn` setup, Tailwind class strings, layout wrappers, and component variants—even though 80–90% of those choices are **already finite, well-defined options inside the installed libraries**.
2. **Boilerplates & Hand-Coded Registries Rot Immediately:**
   Traditional starters and commercial kits force developers to either accept bloated unused files upfront (`todos`, dashboards, auth pages they never asked for) or maintain duplicate hand-written wrapper packs/enums that drift every time `shadcn`, `Tailwind`, or `TanStack` ships an update.
3. **Unstructured "Vibe Coding" Breaks Verification & Design Consistency:**
   Without a structured compilation loop, LLMs frequently hallucinate invalid `shadcn` props, hardcode one-off hex colors instead of `@theme` design tokens, skip accessibility/contrast checks, or break TypeScript compilation—requiring slow human back-and-forth to repair.

---

## 3. The Solution: Decision-Model-Driven UI Assembly Over Real Libraries

Orion solves all three problems by dividing work according to what each AI architecture actually does best:

| Responsibility                                                                                                                                                                             | Who Executes It                                                                                                                                            | Why                                                                                                                                                                                                           |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Free-Form Domain Thinking** (names, copy text, placeholders, business logic, custom edge cases)                                                                                          | **Caller Coding Harness** (`Claude Code`, `Codex`, `OpenCode`, `Pi`, etc.) — _or `gemini-2.5-flash` via AI SDK `experimental_extract` when run standalone_ | Autoregressive LLMs excel at prose, domain semantics, and arbitrary TypeScript logic.                                                                                                                         |
| **Closed-Ended Library, Layout & Styling Decisions** (layout shell, JSX structure slots, `shadcn` presets & components, Tailwind `@theme` tokens, `TanStack` flags, loop completion check) | **Decision Model** (`google.decisionModel('gemini-decision-2')` via Vercel AI SDK `experimental_decide`)                                                   | Evaluates up to **1,000 typed questions in a single forward pass** with **0 output tokens** (`$0.00` on Free Tier 200 RPM / `$0.10 per 1M input tokens` Paid Tier).                                           |
| **Library Option Discovery** (zero duplicate shadow enums)                                                                                                                                 | **Per-Library Option Adapters** (`shadcn`, `Tailwind v4`, `TanStack`, `Next.js`)                                                                           | Reads real options, enums, and JSDoc descriptions directly from installed packages/registries (`MiniSearch`-narrowed per task so no useless tokens are sent).                                                 |
| **Code Emission & Hard Verification**                                                                                                                                                      | **Orion Compiler + Live `orion dev` Watch**                                                                                                                | Runs real `shadcn` installation + deterministic JSX AST emitter onto clean `templates/base`, verifies `tsc --noEmit == 0` and `HTTP 200` on `localhost:3000`, and emits **zero custom runtime abstractions**. |

### Key Principles Defining the Solution

- **Zero Custom Boilerplates or Proprietary UI Runtime:** No `@json-render`, no custom Orion component wrappers, no pre-baked `todos` inside `templates/base`. Generated apps contain pure, idiomatic Next.js `16.5.3` + `shadcn` + Tailwind v4 code that any developer or harness can read and edit immediately.
- **Zero Redundant System-2 LLM / Zero Custom TUI:** Orion exposes clean CLI (`--json`) and MCP (`orion mcp`) surfaces so existing harnesses drive it natively.
- **Zero Runtime Mocks:** Every live run and benchmark calls real AI SDK models (`gemini-decision-2` + optional `gemini-2.5-flash` BYOK). Fake mock models (`Experimental_DecisionMockModelV4`) are strictly quarantined inside offline `*.test.ts` code-path tests.
- **Real-Time Visual Validation (`orion dev`):** When tested by a human, Orion starts `next dev --turbopack` immediately on `http://localhost:3000` so each Decision Loop iteration (Theme $\rightarrow$ Layout $\rightarrow$ Form $\rightarrow$ List $\rightarrow$ Styles) paints live in the browser via HMR.

---

## 4. Target Use Cases & How Orion Works in Practice

### Use Case 1: Supercharging an Existing Coding Harness (`Claude Code` / `Codex` / `OpenCode`)

1. User tells Claude Code: _"Create a simple dark Todo app with a centered card, an input with a Send button, and a checklist."_
2. Claude Code reads `AGENTS.md` / `.mcp.json` and calls Orion (`orion init` $\rightarrow$ `orion build` / `orion mcp`) passing its semantic intent and free-form labels (`heading: "Tasks"`, `placeholder: "Add a todo..."`, `buttonLabel: "Send"`).
3. Orion’s Option Adapters reflect relevant options from `shadcn`, `Tailwind v4`, and `TanStack` (`MiniSearch`-narrowed), and run **2 batched `gemini-decision-2` passes**:
   - **Pass 1 (Macro Layout & Theme):** Selects `centered` container, `Card` outer surface, `shadcn` preset axes (`style`, `baseColor`, `radius`, `font`, `dark` mode), and regions `[form, list]`.
   - **Pass 2 (Child Elements & Component Options):** Inside `form`, selects `inline-row`, `<Input>`, `<Button>` variant; inside `list`, selects `divider-rows`, `<Checkbox>` toggle, delete action, and empty state.
4. Orion invokes real `shadcn` component installation (from local cache/registry), emits clean standard React TSX into `src/app/page.tsx` + `src/components/`, updates `@theme` CSS tokens in `src/app/globals.css`, runs `tsc --noEmit` + `oxlint` + live `HTTP 200` verification, and returns `{ ok: true, files, latencyMs, usage }` to Claude Code.
5. Claude Code seamlessly continues if the user asks for custom behavior (e.g., localStorage persistence, keyboard shortcuts, or complex filtering)—editing plain, standard TypeScript!

### Use Case 2: Standalone Human / Developer Live Validation (`orion run "..." --watch`)

1. Developer runs `export GOOGLE_GENERATIVE_AI_API_KEY=...` (or `GEMINI_API_KEY=...`) and `orion run "Build a minimal warm rounded Todo checklist" --watch`.
2. Orion creates `templates/base`, boots `http://localhost:3000` immediately, uses `gemini-2.5-flash` (`experimental_extract`) for the few free-form labels/placeholders, executes the `gemini-decision-2` JSX Tree Loop step-by-step, and streams HMR updates live into the browser while printing exact per-step latency, confidence, and token cost.

### Use Case 3: Multi-Style Verification Without Writing New Code

Running the **exact same** Orion compiler across three different aesthetic prompts (_"minimal Apple light checklist"_, _"dense dark developer task list"_, _"warm rounded personal planner"_) demonstrates `gemini-decision-2` choosing distinct `shadcn` + `Tailwind v4` combinations on the fly and producing three visually distinct, accessible, type-safe apps.

---

## 5. Expected Outcomes & Quantifiable Gains (Hypotheses to Verify)

| Dimension                                        | Baseline: Raw Coding Agent Alone (Writing Next.js UI from scratch)                   | Expected Orion + `gemini-decision-2` Outcome (Target Hypothesis)                                                                                                                |
| :----------------------------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Output Token Spend (Structural/UI Decisions)** | High (LLM streams 100% of TSX layout, Tailwind classes, CSS tokens, and boilerplate) | **80–95% lower output tokens** on layout/styling/config (`gemini-decision-2` generates **0 output tokens**; cost `$0.00` on Free Tier or `$0.10/1M` input tokens on Paid Tier). |
| **UI Decision Latency**                          | ~10–45 seconds streaming verbose TSX/CSS                                             | **~150–400 ms per batched decision pass** (flat latency across 20–100 reflected library options).                                                                               |
| **First-Pass Build & Type Safety (`compile@1`)** | Variable (prone to invalid `shadcn` props, missing imports, unclosed JSX)            | **~100% deterministic `tsc` + `next build` pass rate** (validated AST/JSX emitter + hard `tsc` verification gate inside the loop).                                              |
| **Design System & Accessibility Consistency**    | Frequent inline hex colors, inconsistent radii, contrast errors                      | **100% real `@theme` tokens & `shadcn` primitives**, verified by automated `@axe-core` contrast/WCAG audits.                                                                    |
| **Codebase Maintainability**                     | Variable quality depending on prompt luck                                            | Clean, minimal, zero-custom-runtime TypeScript files immediately editable by humans and external agents.                                                                        |

_(Per Orion’s evidence policy, exact measured percentages and timings will be populated strictly from committed JSON artifacts produced by our Benchmark Charter below—never asserted before measurement.)_

---

## 6. Credible Benchmark Charter (How We Measure, Compare & Improve)

To ensure Orion’s claims survive scrutiny from senior engineers, YC reviewers, and open-source adopters, our benchmark methodology combines verified practices from **SWE-bench Verified** (repo-level execution tests), **Frontend/Design2Code Evals** (automated DOM, visual, and accessibility checks), **`hyperfine`** (CLI timing), and **`t3code`’s Alternating A/B Harness**:

### 6.1 Core Benchmark Rules (Anti-Fluff Policy)

1. **Control vs. Treatment (Alternating A/B):** Every agentic benchmark runs the exact same caller agent (`Claude Code` / `Codex` / `Gemini Flash`) on the exact same clean `templates/base` starting commit:
   - **Control (Arm A):** Caller agent builds the app directly using standard `npx shadcn` + manual TSX coding (**without** Orion).
   - **Treatment (Arm B):** Same caller agent builds the app driving **Orion (`orion` CLI/MCP + `gemini-decision-2` + Option Adapters)**.
   - Runs alternate (`A, B, B, A`) on the same machine/runner across $N \ge 5$ distinct prompt seeds (`minimal light`, `dark dense`, `warm rounded`, `split priority`, `filtered checklist`) so transient API/machine variance affects both arms equally.
2. **Real Providers Only:** Live benchmarks hit real `gemini-decision-2` (and `gemini-2.5-flash` / caller LLM)—never mock models. API region, exact model ID, and date-stamped pricing table are recorded inside every committed JSON result.
3. **All Runs Published (Including Failures):** Committed JSON logs in `bench/results/` record failed attempts and retries honestly.

### 6.2 The 5 Objective Benchmark Metrics

| Metric Category                                                        | Exact Measurement Method                                                                                                                                                                                                                                                                                                                            | Passing / Success Criteria                                                                                                           |
| :--------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| **1. Speed (`hyperfine` + E2E Wall Clock)**                            | Total wall-clock seconds from initial prompt to green build + HTTP 200 (broken down into: Option Reflection ms, `gemini-decision-2` API ms, `shadcn` install ms, AST emit ms, `tsc`/verify ms).                                                                                                                                                     | Quantifies latency delta vs. Control Arm A and tracks p50/p95 across sprints.                                                        |
| **2. Token Cost & Compute (`USD` + Tokens)**                           | Exact API usage (`total_input_tokens`, `total_output_tokens`, `0` output tokens for `gemini-decision-2`, plus caller agent token logs) converted using published API pricing.                                                                                                                                                                       | Proves true dollar cost per Todo app (e.g., Free Tier `$0` vs Paid `$0.001x` vs Control Arm A).                                      |
| **3. Functional & Build Pass Rate (`compile@1`, `e2e@1`)**             | Automated headless Chromium **Playwright** test suite executed against the freshly generated app on `localhost:3000`: verifies `tsc --noEmit == 0`, `oxlint == 0`, `next build == 0`, zero console/hydration errors, adding a todo via form, toggling completion, deleting/filtering, and UI state reactivity.                                      | **100% functional Todo CRUD & build pass** without manual human fixes.                                                               |
| **4. Accessibility & Style Fidelity (`@axe-core` + DOM/Visual Audit)** | `@axe-core/playwright` scan (0 critical/serious WCAG violations) + automated DOM/CSS verification (asserts `@theme` tokens updated, requested `shadcn` components used, centered/card/input/button/list structural assertions satisfied) + optional VLM-as-judge visual review on captured desktop (`1280×800`) and mobile (`375×812`) screenshots. | Zero critical WCAG violations + passes structural & visual prompt rubric.                                                            |
| **5. Decision Batch Scaling Curve**                                    | Isolated micro-benchmark sending **10, 25, 50, and 100 reflected library options** in one `gemini-decision-2` call across 10 repetitions.                                                                                                                                                                                                           | Verifies latency remains flat (`~150–350ms`), 0 output tokens, and calibrated accuracy/confidence stays high as option count scales. |

### 6.3 Incremental Living Benchmark Protocol (Per-Sprint Verification)

After every future Orion sprint (e.g., adding `TanStack Form`, adding `TanStack Table v9`, later adding `Drizzle` DB in Phase 2), the **Todo Benchmark Suite** is updated with one new assertion matching that sprint's capability (e.g., verifying `TanStack Form` validation triggers cleanly in Playwright) and re-run end-to-end against `templates/base`—ensuring core fundamentals never regress as Orion expands.
