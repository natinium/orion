# @orionstack/exec

Cross-OS process execution primitives for Orion (Task 10D STEP 2).

- **`resolveProjectBinJs(projectRoot, pkg, binName?)`** — resolves a package's
  real JS `bin` entry under a project's `node_modules` via `createRequire`
  (works across npm / pnpm / yarn layouts).
- **`runProjectTool(projectRoot, pkg, binName, args)`** — runs a project-local
  tool (`oxlint`, `oxfmt`, `tsc`, `vitest`, `next`, …) with `process.execPath`
  (`shell: false`), falling back to the `.bin` shim (POSIX shebang, or
  `cmd.exe /d /s /c` with a single command string on Windows).
- **`detectPackageManager(projectRoot)`** — lockfile evidence →
  `pnpm | npm | yarn | bun | undefined`.
- **`runPackageManager(projectRoot, pm, args)`** — installs/exec through the
  detected or recorded package manager; Windows goes through one
  `cmd.exe /d /s /c` command string (`shell: false`).

Hard rules:

1. NEVER pass an args **array** together with `shell: true` — that is Node
   24's deprecated `[DEP0190]` pattern.
2. Windows `.cmd` shims are reached through `cmd.exe /d /s /c` with a command
   string built only from Orion-controlled enum/literal arguments — never
   raw user input.
3. Every helper returns `{ status, stdout, stderr }`; callers own the typed
   error policy.
