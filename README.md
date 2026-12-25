<div align="center">

<img src=".github/assets/orion-logo.svg" alt="Orion" width="110" />

# Orion

**The deterministic configuration brain and JSX compiler for coding harnesses.**

Orion reflects every real option of the libraries your project already installs (`shadcn/ui`, Tailwind CSS v4, TanStack, Next.js), lets a BYOK decision model (`gemini-decision-2` via the Vercel AI SDK `experimental_decide`) choose among them in bounded batched passes, and compiles the decisions into 100% standard, readable Next.js + React + Tailwind v4 TSX — while an external coding harness (Claude Code, Codex, OpenCode, Antigravity, Pi, Cursor) drives everything through plain shell commands.

[![CI](https://github.com/natinium/orion/actions/workflows/ci.yml/badge.svg)](https://github.com/natinium/orion/actions/workflows/ci.yml)
[![Bench](https://github.com/natinium/orion/actions/workflows/bench.yml/badge.svg)](https://github.com/natinium/orion/actions/workflows/bench.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-818CF8.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.12-22D3EE.svg)](package.json)
[![TypeScript 7](https://img.shields.io/badge/TypeScript-7-C084FC.svg)](package.json)

`npx create-orion@latest` — scaffold · `npx @orionstack/cli@latest` — the `orion` CLI

</div>

---

## Why Orion

Frontier coding harnesses already write code better than any in-framework agent. What they lack is ground truth about your installed libraries. Orion inverts the usual design: instead of an offline flag-combinatorics generator or a free-form planner, Orion is a **deterministic evidence layer + decision-model engine + JSX compiler**.

- **Real options, not guesses.** Per-library Option Adapters reflect the actual installed packages — `shadcn@4.24.1` cva variant maps, Tailwind v4 `@theme` tokens, TanStack option interfaces, `NextConfig` declarations — into one unified registry (offline-deterministic, MiniSearch-ranked).
- **The decision model is required, not optional.** Without a configured provider key, AI commands fail loudly (`exit 2`, `MISSING_API_KEY`) with exact setup instructions. Zero silent fallbacks, zero regex guessing, zero runtime mocks — decisions only come from real models.
- **CLI-first for harnesses.** No MCP servers to register, no config files to write. Harnesses call `orion --json` directly: zero setup, zero permanent context tokens, CI-pipeable stdout envelopes.
- **Zero lock-in.** `templates/base` ships zero `@orionstack/*` runtime dependencies. Everything Orion emits is standard, readable, idiomatic React/TypeScript that any developer or harness can edit.
- **Security is a gate, not a review.** AST static rules grounded in real CVEs, a dependency squat-blocklist, and full toolchain gates — one command: `orion check`.

## Quickstart

```bash
# Scaffold the clean Next.js 16.5.3 + React 19.3.1 + Tailwind v4 canvas
npx create-orion@latest my-app
cd my-app && pnpm install

# Store the decision-model key once per machine (BYOK keystore — ergonomic shorthand)
pnpm dlx @orionstack/cli@latest key "YOUR_GEMINI_API_KEY"
# classic equivalents: `orion key set google` (masked prompt) or piped stdin

# Build UI from a natural-language prompt (real gemini-decision-2 loop)
pnpm dlx @orionstack/cli@latest build "a warm, compact todo tracker" --watch
```

The decision model is **`gemini-decision-2`** (Google `v1beta/decisions`, 0 output tokens). The standalone extraction pass defaults to **`gemini-3.5-flash`** — `gemini-2.5-flash` is retired for NEW Google API users, so fresh AI Studio keys must stay on the current generation (`ORION_EXTRACT_MODEL` overrides per environment). Any AI command without a stored key fails loudly with exit `2` `MISSING_API_KEY` — Orion never guesses offline.

> **Note:** the Gemini API is only served from supported locations. Running from an unsupported region (e.g. some cloud sandboxes) yields `400 FAILED_PRECONDITION User location is not supported for the API use` — run from a supported machine, or dispatch the opt-in live-bench workflow below from GitHub-hosted runners.

## Quick Local Install

Cloned the repo and want the real global `orion` command in every terminal and every coding agent? One command boots an ephemeral local registry for a few seconds, installs `@orionstack/cli` globally, and tears itself down — generated apps carry **zero** `@orionstack/*` runtime dependencies, so nothing references the local registry afterwards:

```bash
git clone https://github.com/natinium/orion && cd orion
pnpm install && pnpm build
pnpm install:local          # add --dry-run to verify the flow without touching the global prefix
```

Then, in ANY folder on ANY terminal (Windows, macOS, Linux):

```bash
orion key "YOUR_GEMINI_API_KEY"   # stored once: OS keychain (Credential Manager / Keychain / secret-service) or 0600 file
orion key test                    # live smoke against gemini-decision-2
orion --help                      # the 4-step workflow, printed for every harness
```

Zero-touch guarantees: your `~/.npmrc` is never read for auth and never written (byte-identical after every run), auth rides a temp userconfig, Windows resolves `npm.cmd`/`orion.cmd` through the shell, and an explicit `--prefix` (resolved from your default npm config) keeps nvm/volta/scoop-style custom global prefixes working.

## The 30-Second Tour

```bash
orion init my-app              # clean-room canvas: zero Orion runtime deps
orion key "<YOUR_KEY>"         # BYOK keystore (env → OS keychain → 0600 file); `orion key set google` also works
orion cli search "button"      # ranked real options of the installed libraries
orion schema shadcn__button_variant   # exact Google-contract question schema
orion decide "compact dark dashboard" # single-pass decision query
orion build "a todo tracker" --watch  # bounded Decision Loop + JSX emit
orion check                    # static rules · dep audit · lint · tsc · tests
orion doctor                   # runtime, keys, and canvas health
```

Human developers run `orion build --watch` and watch every Decision Loop iteration paint live in the browser via Turbopack HMR; external harnesses run `orion build ... --json` and consume the structured telemetry envelope on stdout.

## Architecture

```mermaid
flowchart LR
    CLI["@orionstack/cli<br/>orion · create-orion"] --> AI["@orionstack/ai<br/>keystore · decide · loop"]
    CLI --> COMP["@orionstack/compiler<br/>shadcn cache · JSX emitter"]
    CLI --> SEC["@orionstack/security<br/>rules · dep audit · check"]
    CLI --> HAR["@orionstack/harness<br/>kernel · dev server"]
    AI --> AD["@orionstack/adapters<br/>option reflection · narrowing"]
    AD --> CORE["@orionstack/core<br/>errors · exit codes · pins"]
    HAR --> AD
    HAR --> SEC
    CLI --> APP["Generated Next.js app<br/>shadcn · Tailwind v4 · React"]
```

## Packages

| Package                                     | What it ships                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| [`@orionstack/core`](packages/core)         | Exit codes, pinned versions, agent-context detection, Google-contract types           |
| [`@orionstack/adapters`](packages/adapters) | Per-library Option Adapters, unified registry, 2-Tier narrowing, Google contract      |
| [`@orionstack/ai`](packages/ai)             | BYOK keystore, decision-model resolution, call guard, freeform extract, Decision Loop |
| [`@orionstack/compiler`](packages/compiler) | VFS guardrails, shadcn registry cache, pure TSX `JsxTreeEmitter`, `@theme` mutator    |
| [`@orionstack/cli`](packages/cli)           | `orion` + `create-orion` binaries: init, key, search, schema, decide, build, check    |
| [`@orionstack/security`](packages/security) | Static security rules, dependency audit, `runOrionCheck()`                            |
| [`@orionstack/harness`](packages/harness)   | Headless kernel + `DevServerSupervisor` (`orion dev`, `--watch`)                      |
| [`@orionstack/testing`](packages/testing)   | Deterministic test fixtures (`*.test.ts` only — never runtime)                        |
| [`@orionstack/next`](packages/next)         | Phase 2 archive (full-stack runtime reference — not on the active POC surface)        |

## Security: `orion check`

One command gates the whole project. Exit `0` clean · `1` quality failure · `4` security violation.

| Rule                                 | Protects against                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `orion/no-proxy-authz`               | Auth/authorization logic in `proxy.ts`/`middleware.ts` (CVE-2025-29927 middleware bypass) |
| `orion/no-db-outside-dal`            | Database access leaking out of the DAL boundary                                           |
| `orion/no-raw-mcp-registration`      | Unguarded MCP tool registration outside the framework path                                |
| `orion/no-distdir-or-server-secrets` | Custom `distDir` overrides (GHSA-rq6j-fh97-5944) + secrets in server code                 |
| `orion/no-cookie-in-use-cache`       | Cookies/headers captured inside `"use cache"` scopes                                      |
| `orion/no-auth-header-passthrough`   | Auth-header forwarding into outbound fetches (confused-deputy)                            |
| `orion/no-unbounded-retry`           | Unbounded retry loops around network calls                                                |

Plus: a dependency squat-blocklist (`autumn`, `chapa`, `paystack`, `wasp`, …) and minimum safe semver floors (`next ≥ 16.5.2`, `react ≥ 19.3.1`).

## For AI Agents

No MCP setup — invoke the `orion` binary directly. Every command supports `--json` (machine envelope on stdout, human diagnostics on stderr), and `detectAgentContext` adapts output for 19 harnesses (Claude Code, Cursor, Windsurf, Codex, Aider, Copilot, Gemini CLI, …) with fail-fast validation instead of hanging prompts.

| Command                              | AI needed? | Description                                                 |
| ------------------------------------ | ---------- | ----------------------------------------------------------- |
| `orion init`                         | no         | Scaffold the zero-lock-in base canvas                       |
| `orion cli search <query>`           | no         | Ranked offline search over the reflected option registry    |
| `orion schema <key>`                 | no         | Dump the exact Google-contract question schema for a key    |
| `orion key <set/status/remove/test>` | set/test   | BYOK keystore + a real 1-question decision ping             |
| `orion decide [prompt]`              | yes        | Single-pass decision query over narrowed options            |
| `orion build [prompt]`               | yes        | Bounded Decision Loop → JSX/shadcn compile → hard verify    |
| `orion dev`                          | no         | Boot the dev server with health probing (`--watch` uses it) |
| `orion check` / `orion doctor`       | no         | Quality/security gate and environment diagnosis             |

Decision calls require the BYOK key (`orion key set google`); without it, `orion build` / `orion decide` exit `2` with `MISSING_API_KEY` — Orion never guesses.

## Benchmarks

Committed baselines (Node 24, 10 runs / 3 warmups — regenerated by `pnpm bench:all`, gated in CI at >25% p95 regression):

| Command                                       | median  | p95     |
| --------------------------------------------- | ------- | ------- |
| `orion --version`                             | ~108 ms | ~138 ms |
| `orion cli search "table" --json`             | ~108 ms | ~131 ms |
| `orion init bench-app` (17 files, no install) | ~596 ms | ~605 ms |
| `orion check --skip-tests --json` (canvas)    | ~3.0 s  | ~3.2 s  |

### Live POC benchmarks (opt-in, strictly real calls)

The Task 10C harness drives REAL `gemini-decision-2` builds end-to-end — 2-pass decision loop → shadcn registry install → deterministic TSX → `next build` → real-Chromium Playwright CRUD → `@axe-core` WCAG audit — plus a single-pass scaling curve (10/25/50/69/100 reflected options) and an honest Control-vs-Treatment A/B. Zero mocks; results are committed under `bench/results/`:

| Script                                | What it proves                                                            |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `node bench/run-live-3style.mjs`      | 3 genuinely distinct working apps (harness `--spec` + standalone extract) |
| `node bench/run-decision-scaling.mjs` | one forward pass scales 10 → 100 options with `0` output tokens           |
| `node bench/run-poc-ab.mjs`           | raw-LLM control vs Orion decision loop (same gates, same E2E, same axe)   |

```bash
# Local (supported region, GEMINI_API_KEY in env):
node bench/run-live-3style.mjs            # → bench/results/poc-3style.json

# From an unsupported region — dispatch on GitHub-hosted runners instead
# (workflow_dispatch ONLY; never on fork PRs; key lives in Actions secrets):
gh workflow run poc-live-bench.yml -f ab_pairs=3
# → artifacts: poc-3style-results / poc-scaling-results / poc-ab-results
```

## Development

```bash
git clone https://github.com/natinium/orion && cd orion
pnpm install && pnpm build

pnpm test            # every workspace suite
pnpm test:coverage   # ≥85% global / per-package floors
pnpm lint && pnpm format:check && pnpm typecheck
pnpm check:deps      # knip: zero dead exports / orphaned deps
pnpm test:cli-smoke  # packed-tarball E2E: init → install → reflect → doctor → key → unkeyed-build guard → check
pnpm bench:all       # decision eval + latency benchmarks vs committed baselines
pnpm release:audit   # pack all 9 tarballs, verify, install, run packed binaries
```

Full docs live in [`apps/docs`](apps/docs) and [`docs/v3`](docs/v3) (product description, ecosystem, component PRDs, technical system design).

## Repository Layout

```
packages/        the 9 @orionstack/* packages (publish-ready, provenance on)
templates/base   the clean-room Next.js canvas (the init source of truth)
templates/next-web  Phase 2 full-stack archive (kept as reference, not on the POC surface)
apps/            docs + web
bench/           latency harness + committed baselines
fixtures/        security-negative-app: intentionally vulnerable scenarios
scripts/         E2E smoke, release audit, emit-meta
```

## License

[MIT](LICENSE) © Natnael Mesele
