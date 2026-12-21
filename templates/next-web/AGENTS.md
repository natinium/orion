# AGENTS.md — Orion Reference Template (`@orionstack/template-next-web`)

Grounding file for autonomous agents (Codex / Claude / Gemini CLIs). Read this
before touching the codebase.

## Stack pins (do not drift)

| Layer   | Pin                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| Next.js | `16.5.3` (`cacheComponents: true`)                                                                          |
| React   | `19.3.1`                                                                                                    |
| Auth    | `better-auth@1.7.31` (drizzle adapter, email+password, organization)                                        |
| DB      | `drizzle-orm@0.45.4` + `@libsql/client@0.18.0` (default) / `@neondatabase/serverless@1.2.2` (postgres URLs) |
| RPC     | `@orpc/*@1.17.4` (RPC + OpenAPI 3.1)                                                                        |
| AI      | `ai@7.1.15` + `@ai-sdk/openai@4.0.141` + `@json-render/core@0.24.0`                                         |
| MCP     | `mcp-handler@2.6.0` + `@modelcontextprotocol/server@2.6.0`, spec `2025-11-25`                               |
| State   | `zustand@5.1.0` (per-request), `nuqs@2.10.3`, TanStack `query/form/table`                                   |
| Styling | `tailwindcss@4.3.5` (CSS-first, no config file)                                                             |

## Non-negotiable rules

1. **DAL owns every DB touch.** Pages and route handlers never import
   `drizzle-orm` directly; they call `src/features/todos/dal.ts`, which
   enforces `authDal.requireSession` + per-user filters.
2. **Infrastructure failures are never `null`.** The session guard returns
   `ok(null)` only when there is truly no session; throws become
   `AUTH_INFRA_ERROR` (see `@orionstack/next`).
3. **MCP is bearer-only.** Cookie-authenticated requests to `/api/mcp` get
   `401` + `WWW-Authenticate` pointing at `/.well-known/mcp.json`. Tool
   descriptors are pinned by SHA-256 in `.orion/mcp-lock.json`; any drift
   throws `MCP_LOCK_MISMATCH` at startup.
4. **`server-only` stays in server modules.** Client components import DAL
   results via oRPC/queries, never the DAL itself.
5. **Conventional Commits**: scopes `next`, `templates`, `testing`, `ci`,
   `repo`, `core`.

## Commands

```sh
pnpm dev            # next dev
pnpm build          # next build
pnpm typecheck      # tsc --noEmit
pnpm lint           # oxlint --type-aware .
pnpm test           # vitest run (unit + security contracts)
pnpm test:e2e       # playwright (boots production server, port 3211)
pnpm db:push        # drizzle-kit push to $DATABASE_URL (default file:./.data/local.db)
```

## Test environment contract

- Unit tests run against `DATABASE_URL=file::memory:?cache=shared` (set in
  `vitest.config.ts`) with `ensureSchema()` bootstrap.
- E2E runs against `file:./.data/e2e.db` (fresh, pushed by webServer command).
- `OPENAI_API_KEY` unset ⇒ the AI chat route streams a deterministic mock —
  builds and tests are always offline-safe.
