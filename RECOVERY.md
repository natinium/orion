# ORION — Environment Recovery Guide

This VM is **recyclable**: the workspace can be wiped at any time. Everything
that matters is either (a) pushed to GitHub, or (b) stored in a persistent
location documented here. Follow this guide to resume work in under 10
minutes after a recycle.

**Iron rule: commit and push after every meaningful milestone.** A commit
that only exists locally does not exist at all.

---

## 1. Persistent locations on this VM

| What                    | Where                                                    | Survives recycle?                     |
| ----------------------- | -------------------------------------------------------- | ------------------------------------- |
| Project workspace       | `/home/z/my-project/`                                    | YES                                   |
| GitHub fine-grained PAT | `/home/z/my-project/.secrets/github_pat.txt` (chmod 600) | YES                                   |
| Git credential store    | `~/.git-credentials` (chmod 600)                         | NO — restore from `.secrets` (see §3) |
| Repo clone              | `/home/z/my-project/orion-live`                          | YES                                   |
| Session reports         | `/home/z/my-project/download/`                           | YES                                   |

The PAT is a **fine-grained personal access token** for the `natinium`
account with repository write + PR write scopes on `natinium/orion`. It is
NEVER committed to the repo — if it ever leaks, rotate it at
`github.com/settings/personal-access-tokens` and update `.secrets/`.

## 2. Repo layout & branch model

- GitHub: `https://github.com/natinium/orion` (remote `origin`)
- Branches: `main` ← `dev` ← `feat/*`; PRs target `dev`
- `dev` baseline for Task 03: `cdeb906` (Task 02 squash merge)
- Task 03 branch: `feat/template-next-web`

## 3. Recovery steps (after a recycle)

```bash
# 1. Tooling (pnpm may be gone — reinstall)
npm i -g pnpm@10.34.10
pnpm --version

# 2. Restore git credentials from the persistent secret store
umask 077
printf 'https://natinium:%s@github.com\n' "$(cat /home/z/my-project/.secrets/github_pat.txt)" > ~/.git-credentials
git config --global credential.helper store
git config --global user.name  "Natnael Mesele"
git config --global user.email "nmesele5@gmail.com"

# 3. Verify the token + repo state
TOKEN=$(cat /home/z/my-project/.secrets/github_pat.txt)
curl -s -H "Authorization: Bearer $TOKEN" https://api.github.com/user | grep login
cd /home/z/my-project/orion-live
git fetch origin && git status && git log --oneline -5

# 4. Install + verify gates
pnpm install --frozen-lockfile
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
```

If `orion-live` was wiped: `git clone https://github.com/natinium/orion.git
/home/z/my-project/orion-live && cd orion-live && git checkout
feat/template-next-web`.

### Checking CI without the gh CLI

`gh` may not be installed. Use the REST API with the PAT:

```bash
TOKEN=$(cat /home/z/my-project/.secrets/github_pat.txt)
# latest runs on the branch
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.github.com/repos/natinium/orion/actions/runs?branch=feat/template-next-web&per_page=5" \
  | python3 -c "import json,sys; [print(r['name'], r['status'], r['conclusion'], r['html_url']) for r in json.load(sys.stdin)['workflow_runs']]"
```

## 4. Task status ledger

| Task                                                                                 | State                                                  |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Task 01 — monorepo bootstrap, CI (7 jobs)                                            | DONE, merged to `dev`                                  |
| Task 02 — `@orionstack/core` + plugin-stress fixture                                 | DONE, merged to `dev` (`cdeb906`)                      |
| Task 03 — test infra + `@orionstack/next` + `templates/next-web` + CI `template-e2e` | DONE, merged to `dev` (`c338045`, PR #2, CI 8/8 green) |
| Sprint 2 — `@orionstack/registry` + `compiler` + `cli` Tier 1                        | NOT STARTED                                            |

### Task 03 progress checkpoint (FINAL — task complete)

- [x] Root vitest `projects` config, coverage v8 thresholds (>=85% for
      `packages/core` + `packages/next`) — verified exit 0 on VM
- [x] Husky 3-layer hooks — verified live: lint-staged pipeline <3s,
      commitlint header cap 100, pre-push full gates, `vitest related`
      resolves cross-project graphs (32 tests on 2 changed files)
- [x] `packages/next`: query split (`query.tsx` + `query-client.tsx`
      carrying `"use client"`), auth-dal, mcp; coverage 95% lines /
      86% branches / 100% funcs
- [x] `templates/next-web`: full reference app (see §5 gotchas for the
      lazy-db and use-client boundary fixes)
- [x] Security suites: dal.security (8), flight-negative (10),
      mcp-integrity (12), todos-table (5), artifacts (4) — all green
- [x] `pnpm build` green; knip 0 issues; oxlint 0 warnings
- [x] Playwright E2E 13/13 chromium specs green (twice, on VM)
- [x] CI `template-e2e` job (chromium, production build, report artifact)
- [x] PR #2 to `dev` — all CI green (8/8 incl. macOS legs + template-e2e), squash-merged as `c338045` 2026-12-21
- [x] Task 03 report delivered (`docs/TASK03_REPORT.md` on the branch + `/home/z/my-project/download/Orion_Task03_Report.md`)

## 5. Hard-won environment gotchas (do not rediscover these)

1. **`"use client"` + `sideEffects: false`**: a client entry that only
   re-exports can be tree-shaken THROUGH, dropping the directive and
   putting `useState` into the RSC graph (`next build` fails). Fix (already
   applied): the defining module carries `"use client"` (see
   `packages/next/src/query-client.tsx`) and `package.json` sideEffects
   whitelists the client modules.
2. **Eager db connect breaks `next build`**: route modules are imported
   during page-data collection; `src/db/index.ts` must stay lazy (Proxy)
   and `mkdirSync` the parent dir of `file:` URLs.
3. **TS 7.1.2**: emitting tsconfigs need explicit `rootDir: "./src"`;
   tsconfigs using Node globals need `"types": ["node"]`; declaration
   portability (TS2883) requires exported type annotations (see
   `templates/next-web/src/features/todos/queries.ts`).
4. **oxfmt vs generated artifacts**: byte-comparing committed generated
   files against generator output fails after oxfmt reformats them. Verify
   semantically (import the module, `toEqual`); regenerate +
   `pnpm exec oxfmt --write` (see `templates/next-web/src/__tests__/artifacts/generate.test.ts`).
5. **knip 6.57.0 on 4 GB VM**: run `KNIP_DISABLE_RAW_TRANSFER=1 pnpm
   check:deps` locally; CI runs plain `pnpm check:deps`.
6. **TanStack Table v9 legacy surface**: the `columns` option resolves
   against `ColumnDef<TFeatures, TData, unknown>`; annotate arrays as
   `ReadonlyArray<LegacyColumnDef<TData, any>>`.
7. **oxlint type-aware needs built dist**: run `pnpm build` before lint on
   fresh checkouts (CI lint job already does this).
8. **Sandbox quirk**: the shell may inject `DATABASE_URL=file:/home/z/
   my-project/db/custom.db`; the lazy db + mkdir fix handles it.

## 6. Commit discipline

- Conventional Commits; valid scopes: `next`, `templates`, `testing`,
  `ci`, `repo`, `core`; header <= 100 chars (commitlint enforces).
- Hooks: pre-commit (<3s) lint-staged + `vitest related`; commit-msg
  commitlint; pre-push full gates (skipped when `CI=true`).
- NEVER bypass with `--no-verify` unless the failure is proven to be hook
  infrastructure (not code); fix the real issue instead.
