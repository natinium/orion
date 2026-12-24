# @orionstack/adapters

Part of the [Orion](https://github.com/natinium/orion) monorepo.

Per-Library Option Reflectors: reflect REAL options from installed libraries
(`shadcn` preset axes, Tailwind CSS v4 utility scales, `@tanstack/react-form`

- `@tanstack/react-table` declaration flags, `next` config declarations, any
  Zod schema) into one Google-Decisions-compliant `UnifiedOption` registry, then
  narrow to task-relevant questions with 2-Tier `MiniSearch` (`<= 35` questions
  per request). Zero hand-written shadow enums.

See the [root README](https://github.com/natinium/orion#readme) and
`docs/v3/` for the full architecture. MIT licensed.
