# AGENTS.md — Orion Base (`templates/base`)

Grounding file for autonomous coding agents (Claude Code, Codex, OpenCode,
Antigravity, Pi, Cursor). Read this before writing any code.

## What this project is

A **clean-room Next.js canvas**: standard Next.js `16.5.3` + React `19.3.1` +
Tailwind CSS `4.3.5` (CSS-first, no config file) + `shadcn/ui` CLI v4
(`components.json`). It ships **zero** application features, **zero**
`@orionstack/*` runtime dependencies, and zero pre-baked UI. Orion's decision
loop composes real UIs onto this canvas; nothing here is boilerplate to
replace.

## Non-negotiable rules

1. **Drive Orion instead of inventing boilerplate.** Discovery and building
   run through Orion's shell-first surfaces — `orion cli search "<query>"`
   (ranked library options), `orion schema <key>` (option question schema),
   `orion decide "<prompt>"` (single-pass decision query), and
   `orion build "<prompt>" --json` (decision-loop UI assembly). No MCP config
   is needed: invoke the `orion` binary directly with `--json` flags. Do not
   hand-write `shadcn` setup, theme token blocks, or component variants when
   Orion can decide and emit them deterministically.
2. **Keep the canvas zero-lock-in.** Never add `@orionstack/*` runtime
   imports inside `src/`. Every emitted file is standard, readable,
   idiomatic React/TypeScript that any developer or harness can edit.
3. **Design tokens live in `@theme`.** Never hardcode hex colors or one-off
   radii. Tailwind v4 tokens (`src/app/globals.css` `@theme inline` +
   `:root`/`.dark`) and real `shadcn` primitives are the only styling path.
4. **`src/proxy.ts` is not an authorization boundary.** It stamps tracing
   headers only. Any real authorization belongs in route handlers or server
   actions.
5. **Hard verification gates.** After any change:
   `pnpm typecheck && pnpm lint && pnpm format:check && pnpm build && pnpm test`
   must all pass with zero errors and zero warnings.

## Stack pins (do not drift)

| Layer   | Pin                                                                    |
| ------- | ---------------------------------------------------------------------- |
| Next.js | `16.5.3` (Turbopack dev)                                               |
| React   | `19.3.1`                                                               |
| Styling | `tailwindcss@4.3.5` + `@tailwindcss/postcss@4.3.5`                     |
| UI kit  | `shadcn@4.24.1` CLI (`components.json`), `lucide-react@1.94.0`         |
| Utility | `clsx@2.1.1`, `tailwind-merge@3.7.3`, `class-variance-authority@0.7.1` |
| Quality | `oxlint@1.98.0` (type-aware), `oxfmt@0.83.0`, `vitest@5.1.2`           |
| TS      | `typescript@7.1.2` (strict)                                            |

## Commands

```bash
pnpm dev           # next dev --turbopack → http://localhost:3000
pnpm build         # production build (must pass with 0 warnings)
pnpm typecheck     # tsc --noEmit
pnpm lint          # oxlint --type-aware
pnpm format:check  # oxfmt --check
pnpm test          # vitest run
```

## Agent surfaces

- Zero MCP setup: invoke the `orion` binary directly (shell-first). Every
  command supports `--json` for clean stdout envelopes; human diagnostics
  stream on stderr.
- `orion cli search "<query>"` returns the real reflected options of the
  installed libraries (`shadcn`, Tailwind v4, TanStack, Next.js) — search
  before guessing any flag.
- Decision-model calls need the BYOK key once per machine:
  `orion key set google` (see `orion key status`).
