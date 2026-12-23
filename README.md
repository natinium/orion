<div align="center">

<img src=".github/assets/orion-logo.svg" alt="Orion" width="110" />

# Orion

**Deterministic full-stack TypeScript, with an AI-native control plane.**

Scaffold production-ready Next.js apps, generate schema-driven vertical slices, and let AI agents drive it all through a closed capability registry — where every write is validated, every plan is Zod-strict, and nothing breaks without API keys.

[![CI](https://github.com/natinium/orion/actions/workflows/ci.yml/badge.svg)](https://github.com/natinium/orion/actions/workflows/ci.yml)
[![Bench](https://github.com/natinium/orion/actions/workflows/bench.yml/badge.svg)](https://github.com/natinium/orion/actions/workflows/bench.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-818CF8.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.12-22D3EE.svg)](package.json)
[![TypeScript 7](https://img.shields.io/badge/TypeScript-7-C084FC.svg)](package.json)

`npx create-orion@latest` — scaffold · `npx @orionstack/cli@latest` — the `orion` CLI

</div>

---

## Why Orion

Most AI-native frameworks make the model guess. Orion inverts that: a **closed registry** of capabilities (CRUD features, UI surfaces, presets) with exact JSON Schema input contracts, a **deterministic compiler** that turns validated blueprints into code, and an AI layer that can _accelerate_ — but never bypass — the schema gate.

- **Deterministic by construction.** Same inputs, same bytes: scaffold → feature → sync produces identical trees, run over run — pinned toolchain, byte-identical lockfiles, verified in CI on every push.
- **AI is a controlled accelerant.** `DecisionModelV4` resolves through 3 tiers (native providers → adapter models → offline heuristics). No keys? Everything still works, deterministically.
- **Security is a gate, not a review.** Seven AST static rules grounded in real CVEs, a dependency squat-blocklist, and MCP lockfile integrity — one command: `orion check`.
- **Agents are first-class.** `orion mcp` exposes six tools over stdio; `AGENTS.md` discovery adapts output for 19 harnesses; external agents never trigger System 2 planning.
- **Zero lock-in.** `orion eject` inlines the runtime helpers into your repo and rewrites every import. Own your code.

## Quickstart

```bash
# Scaffold a production-ready Next.js app (libsql + vercel by default)
npx create-orion@latest my-app

# or with a natural-language prefill — AI when keyed, deterministic otherwise
npx @orionstack/cli@latest init my-saas --prompt "postgres docker app" --yes
```

```bash
cd my-app && pnpm dev
```

## The 30-Second Tour

```bash
orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)"
# → Drizzle schema · tenant-scoped DAL · oRPC API · TanStack table+form
# → MCP tool descriptors · security tests · registries + lockfile refreshed

orion ui card spotlight --prompt "apple style warm glass gradient"
# → archetype search → bounded decide (≤6 overrides) → Zod gate → compiler

orion sync        # regenerate registries, repin the MCP lockfile, diff schema
orion check       # 7 static security rules · dep audit · MCP lock · lint · tsc · tests
```

Interactive and agent-facing front-ends over the same kernel:

```bash
orion        # Ink TUI — Plan/Build modes, / commands, question & approval cards
orion --mini # readline session for terminals without raw mode
orion mcp    # MCP server over stdio — 6 deterministic tools, stdout is JSON-RPC only
```

## Architecture

```mermaid
flowchart LR
    CLI["@orionstack/cli<br/>orion · create-orion"] --> HAR["harness<br/>TUI · mini · mcp"]
    AGENT["External agents<br/>AGENTS.md · orion mcp"] --> HAR
    HAR --> KERNEL["HarnessKernel<br/>event log · PLAN/BUILD"]
    KERNEL --> AI["@orionstack/ai<br/>DecisionModelV4 · planner"]
    KERNEL --> COMP["@orionstack/compiler<br/>VFS · guardrails · codegen"]
    KERNEL --> SEC["@orionstack/security<br/>rules · dep audit · mcp-lock"]
    COMP --> REG["@orionstack/registry<br/>schemas · presets · search"]
    SEC --> CORE["@orionstack/core<br/>schemas · errors · exit codes"]
    AI --> CORE
    REG --> CORE
    CLI --> APP["Generated Next.js app<br/>Drizzle · oRPC · TanStack"]
```

## Packages

| Package                                     | What it ships                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [`@orionstack/core`](packages/core)         | Blueprint/manifest schemas, errors, exit codes, agent-context detection                    |
| [`@orionstack/registry`](packages/registry) | Closed capability registry: input schemas, offline MiniSearch, base62 presets (720 combos) |
| [`@orionstack/compiler`](packages/compiler) | VFS composition, guardrails, AST transforms, init/feature/ui codegen, sync, eject          |
| [`@orionstack/next`](packages/next)         | Runtime layer for generated apps: MCP helpers, DAL primitives, query clients               |
| [`@orionstack/cli`](packages/cli)           | `orion` + `create-orion` binaries, Tier 1 commands, `orion check`                          |
| [`@orionstack/testing`](packages/testing)   | Deterministic mocks: `MockDecisionModelV4`, planner streams, security assertions           |
| [`@orionstack/security`](packages/security) | Static security rules, dependency audit, MCP lock integrity, `runOrionCheck()`             |
| [`@orionstack/ai`](packages/ai)             | 3-tier decision resolver, bounded UI configurator, safety gate, System 2 planner           |
| [`@orionstack/harness`](packages/harness)   | Headless kernel, Ink TUI, mini fallback, stdio MCP server                                  |

## Security: `orion check`

One command gates the whole project. Exit `0` clean · `1` quality failure · `4` security violation.

| Rule                                 | Protects against                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `orion/no-proxy-authz`               | Auth/authorization logic in `proxy.ts`/`middleware.ts` (CVE-2025-29927 middleware bypass) |
| `orion/no-db-outside-dal`            | Database access leaking out of the DAL boundary                                           |
| `orion/no-raw-mcp-registration`      | Unguarded MCP tool registration outside the framework path                                |
| `orion/no-distdir-or-server-secrets` | Custom `distDir` overrides (GHSA-rq6j-fh97-5944) + secrets in server code                 |
| `orion/no-cookie-in-use-cache`       | Cookies/headers captured inside `"use cache"` scopes                                      |
| `orion/no-auth-header-passthrough`   | Auth-header forwarding into outbound fetches (MCP confused-deputy)                        |
| `orion/no-unbounded-retry`           | Unbounded retry loops around network calls                                                |

Plus: a dependency squat-blocklist (`autumn`, `chapa`, `paystack`, `wasp`, …), minimum safe semver floors (`next ≥ 16.5.2`, `react ≥ 19.3.1`, `@modelcontextprotocol/sdk ≥ 1.32.3`), and SHA-256 verification of `.orion/mcp-lock.json` against every generated MCP tool.

## For AI Agents

```bash
orion mcp   # stdio MCP server — stdout is pure JSON-RPC
```

| Tool                      | Deterministic? | Description                                                            |
| ------------------------- | -------------- | ---------------------------------------------------------------------- |
| `orion_search`            | yes            | Ranked offline capability search                                       |
| `orion_schema`            | yes            | Exact JSON Schema input contract per capability                        |
| `orion_inspect`           | yes            | Manifest, config, features, MCP lockfile integrity                     |
| `orion_compile_blueprint` | yes            | Compile a Zod-validated blueprint (`dryRun` default) — no LLM involved |
| `orion_sync`              | yes            | Regenerate registries + repin the MCP lockfile                         |
| `orion_check`             | yes            | Full `orion check` JSON report                                         |

Orion detects 19 agent harnesses (Claude Code, Cursor, Windsurf, Codex, Aider, Copilot, Gemini CLI, …) via `detectAgentContext` and adapts its output: fail-fast validation instead of hanging prompts, `AGENTS.md` discovery help, and a hard guarantee that external sessions never wake the System 2 planner.

## Benchmarks

Committed baselines (Node 24, `node-timer` fallback, 10 runs / 3 warmups — regenerated by `pnpm bench:all`, gated in CI at >25% p95 regression):

| Command                                                | median  | p95     |
| ------------------------------------------------------ | ------- | ------- |
| `orion --version`                                      | ~108 ms | ~138 ms |
| `orion cli search "table" --json`                      | ~108 ms | ~131 ms |
| `orion init bench-app` (72 files, no install)          | ~596 ms | ~605 ms |
| `orion g feature invoices` (11 files + sync)           | ~865 ms | ~899 ms |
| `orion sync --json`                                    | ~805 ms | ~834 ms |
| `orion check --skip-tests --json` (reference template) | ~3.0 s  | ~3.2 s  |

The decision eval suite runs 40 ground-truth tasks (10 routing + 30 UI-config) through both the `DecisionModelV4` decide path (deterministic mocks) and the offline heuristic — 40/40 accuracy, with p50/p95 latency committed per run.

## Development

```bash
git clone https://github.com/natinium/orion && cd orion
pnpm install && pnpm build

pnpm test            # every workspace suite
pnpm test:coverage   # ≥85% thresholds on all enforced packages
pnpm lint && pnpm format:check && pnpm typecheck
pnpm test:cli-smoke  # packed-tarball E2E: init → feature → ui → sync → build → eject
pnpm bench:all       # decision eval + latency benchmarks vs committed baselines
pnpm release:audit   # pack all 9 tarballs, verify, install, run packed binaries
```

Full docs live in [`apps/docs`](apps/docs) (`index`, `getting-started`, `cli-reference`, `security`).

## Repository Layout

```
packages/        the 9 @orionstack/* packages (publish-ready, provenance on)
templates/       next-web reference template (the init source of truth)
apps/            docs + web
bench/           decision eval suite + latency harness + committed baselines
fixtures/        security-negative-app: 10 intentionally vulnerable scenarios
scripts/         E2E smoke, release audit, emit-meta
```

## License

[MIT](LICENSE) © Natnael Mesele
