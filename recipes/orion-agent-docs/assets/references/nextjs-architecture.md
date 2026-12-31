# Next.js 16 architecture rules Orion emits

- **App Router navigation**: multi-page slices link through
  `<AppNav />` (`next/link` + `usePathname()`, routes from the shared
  `APP_ROUTES` registry in `<lib>/orion-routes.ts`). Never hand-roll
  `<a href>` for internal navigation.
- **Server vs client**: `page.tsx` is a Server Component rendering the
  workspace; the workspace carries `"use client"` on its defining file.
  Keep server-only work (fs, secrets) in Server Components/actions.
- **Hydration safety**: NEVER read `localStorage`/`window` during render.
  Orion's workspaces initialize `useState([])`, load persistence INSIDE
  `useEffect`, and gate the save effect behind a `hasHydrated` ref so the
  first mount cannot wipe stored items.
- **HMR waves**: while a dev server is live, `orion build` flushes 4
  compilable waves and waits for each to paint (`data-orion-wave`); the
  final output is byte-identical to the atomic build.
