# Orion on EXISTING projects (brownfield)

## 1. Perceive first (zero AI tokens, <100ms)

```bash
orion inspect --json        # conventions, routes, components, insertion slots
orion route list --json     # discovered App Router pages + the APP_ROUTES registry
```

`inspect` reports the repo's REAL conventions — package manager
(pnpm/npm/yarn/bun), router (`app` | `pages` | `none`), app dir
(`src/app` vs `app`), import alias (`@` vs `~` vs `#`), Tailwind v3 vs
v4, existing `components.json` + primitives on disk, and the toolchain
(oxlint/eslint/biome/prettier). Read `data.conventions` before building.

## 2. The homepage is protected

`orion build "<prompt>"` WITHOUT `--route` on a repo with a custom
homepage refuses with `EXISTING_HOMEPAGE_PROTECTED` (exit 2) and leaves
your `page.tsx` byte-identical. Build a route slice instead:

```bash
orion build "an orders table with totals" --route /orders --json
```

- `/orders` → `<appDir>/orders/page.tsx` + `<componentsDir>/orders-workspace.tsx`
- the route registers in `<lib>/orion-routes.ts` (`APP_ROUTES`, additive
  only) and `<AppNav />` links every registered route via `next/link`
- existing `components.json` theme, `globals.css`, and `utils.ts` are
  NEVER touched; only MISSING primitives are installed
- `--route / --overwrite` is the explicit way to replace a homepage

## 3. What Orion respects on brownfield repos

- package manager: installs run through YOUR lockfile's manager
- linter: `.oxlintrc.json` present → `oxlint .`; otherwise your own
  `npm/yarn/pnpm run lint` script runs; format touches only
  Orion-created/modified files
- Tailwind v3 repos: Orion skips the v4 `@theme inline` edits
- existing primitives: `shadcn add` only fetches what is MISSING

## 4. Path B on brownfield (bespoke UIs)

When the grammar can't cover the request, `orion build --route /<feature>`
still installs missing primitives + emits the DUAL-SLOT skeleton
(`ORION_STATE_SLOT` above the return, `ORION_JSX_SLOT` inside it) with
`slotContract.existingProjectComponents` listing what is already on disk —
fill the slots, keep the file compiling, run `orion check`.
