---
name: orion
description: Drive the Orion decision-model UI compiler (init → dev → build → check) without wasting turns on exploration. Use when a project uses Orion (@orionstack) or the user asks for UI generation via Orion.
---

# Orion — agent fast path (read this FIRST, then act; no exploration needed)

Orion compiles natural language (or a JSON spec) into a real Next.js 16 +
Tailwind v4 + shadcn/ui app through a bounded decision loop. Everything is
verified (oxlint + tsc + vitest). DO NOT hand-code the UI and DO NOT burn
turns on `cli search` / `schema` unless overriding one specific library flag.

## 0. PATH troubleshooting (Windows, non-interactive shells)

1. Try `orion --version` first — it may already be on PATH.
2. Missing? Check the global npm/fnm/nvm bin dirs before searching the
   filesystem: `%APPDATA%\npm`, `fnm env --use-on-cd --shell power-shell`,
   `$env:NVM_HOME\node_modules\..`, or `npm prefix -g`.
3. Still missing? `npm ls -g @orionstack/cli` finds the install root; run the
   bin from `node_modules\@orionstack\cli\dist\bin.mjs` via `node`.
4. Node must be >= 22.12 (`node -v`). fnm/nvm users: switch before running.

## 1. Mandatory fast workflow (4 commands, in order)

```bash
orion init . --yes --json          # 1. scaffold (official create-next-app + overlays)
orion dev start --open --json      # 2. background dev server + opens the browser (returns immediately; CI-safe)
orion build "<detailed prompt>" --json   # 3. decide → emit → verify (paints live via HMR)
orion check --json                 # 4. security + lint + format + tsc + vitest gate
```

- `orion init <name> --yes --json` scaffolds a subdirectory instead of `.`.
- Have a typed spec? Skip extraction entirely:
  `orion build "<prompt>" --spec "$(cat spec.json)" --json`.
- Never hang: `dev start` returns at once. Logs: `.orion/dev.log`,
  stop with `orion dev stop --json`, health with `orion dev status --json`.
- VERIFY `dev start` BEFORE building: the `--json` envelope must read
  `ok: true` and carry `data.url` — trust that URL (e.g.
  `http://127.0.0.1:3001`), never assume port 3000. Ports auto-increment
  when 3000 is busy (another local app holding 3000 pushes Orion to 3001,
  3002, … — the trace on stderr shows `port_select → server_boot →
  http_ready → browser_open → app_verified`), so Orion can never mistake
  another app's page for yours. Pass `--strict-port` to refuse advancing.
- Run clean simple single commands — NO PowerShell stopwatch wrappers
  (`[System.Diagnostics.Stopwatch]` and friends). `orion build --json`
  already reports the full per-stage `timings` breakdown on stdout.
- LIVE PROGRESSIVE BUILD: with `orion dev start --open --json` running,
  the next `orion build` automatically paints the app live in the open
  browser as 4 compilable HMR waves (theme & shell → +input form →
  +display list & badges → +filter tabs & stats). Keep the server alive
  and watch Chrome assemble the UI; force it off with `--no-progressive`.
- On `build` failure read the JSON `steps[].reason` + `lastStep` diagnostics,
  then RE-RUN `orion build` (the loop repairs its own earlier files — never
  hand-patch generated files between retries).
- `orion build --open` boots the dev server on a free port + opens the
  browser itself before Wave 1 when no server is live yet, and every wave
  line on stderr prints the exact live URL (`⚡ HMR Wave 1/4: … →
  http://127.0.0.1:3001`).

## 2. Rich context (`--context`) — better decisions, better UI

When the user gives brand/audience/visual context, pass it as a JSON object
so the Wave 0 worker selection and every worker decision see it:

```bash
orion build "<prompt>" --context '{"brandMood":"warm minimal","targetAudience":"students","visualDirection":"soft rounded, generous spacing"}' --json
```

Fields (all optional except `prompt`, which the positional prompt fills):
`brandMood`, `targetAudience`, `visualDirection`, `projectType`,
`domainConstraints` (string[]), `existingFilesSummary`, `customInstructions`.
An explicit `--workers style-theme,ui-tree` override skips Wave 0 scoring.

## 3. FreeformUiSpec — pass `--spec` for deterministic builds

```json
{
  "appTitle": "Task Tracker",
  "entityName": "task",
  "heading": "Tasks",
  "inputPlaceholder": "Add a task",
  "submitLabel": "Add",
  "emptyStateText": "No tasks yet.",
  "fields": [
    {
      "name": "priority",
      "label": "Priority",
      "kind": "enum",
      "enumValues": ["low", "medium", "high"]
    },
    { "name": "dueTomorrow", "label": "Due tomorrow", "kind": "boolean" }
  ]
}
```

`fields` lists EVERY user-facing item field — the emitted UI renders
ONLY from this list (include the primary text and completion booleans;
`id`/`createdAt` stay pipeline-managed). `subtitle` and `filterLabels`
are optional.

## 4. Recipe library (inspect the capability-sandboxed tool recipes)

```bash
orion recipe list --json          # discovered recipes + hierarchical targets
orion recipe inspect shadcn --json  # full target/step/verify[] contract
orion recipe run nextjs-app --dry-run   # compose the plan without executing
```

## 5. Path B dual-slot skeleton (bespoke UIs)

When the grammar does NOT fully cover the request (drag/drop kanban,
canvas tools, bespoke wizards), `orion build` still installs every decided
shadcn component + theme, then emits a compiling dual-slot skeleton with
TWO clearly-marked regions you fill:

- `ORION_STATE_SLOT_START/END` (above the `return`) — custom state, types,
  drag/drop handlers, derived data. `useState` / `useEffect` / `useRef`
  are ALREADY imported.
- `ORION_JSX_SLOT_START/END` (inside the `return`) — the bespoke visual
  composition; every decided component is imported and rendered as a
  valid placeholder you can move.

`slotContract.availableTokens` in `orion build --json` lists EVERY
installed component + design token. Keep the file compiling while you
fill the slots (`orion check` proves it).

## 6. Existing projects & references (read on demand)

Brownfield repos: run `orion inspect --json` FIRST (conventions, routes,
slots, zero AI tokens). Build into existing apps with `--route /<feature>`
(the homepage is protected). Compact `--json` is the default — pass
`--verbose` for raw probability maps. Details:

- [references/existing-projects.md](references/existing-projects.md)
- [references/nextjs-architecture.md](references/nextjs-architecture.md)

## 7. Hard rules

- Do NOT manually edit generated UI files when `orion build` succeeds.
- If `orion check --json` passes, DONE — summarize the live URL
  (the exact `data.url` from `dev start --json`), the emitted files, and
  the check metrics.
- Keep the canvas zero-lock-in: never add `@orionstack/*` imports inside `src/`.
