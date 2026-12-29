# Orion workflow (this project is Orion-managed)

Orion compiles natural language (or a JSON spec) into a real Next.js app
through a bounded decision loop, verified by oxlint + tsc + vitest. Do NOT
hand-code the UI; drive Orion instead.

Fast path:

```bash
orion init . --yes --json          # scaffold (official create-next-app + recipes)
orion dev start --open --json      # background dev server + opens the browser
orion build "<detailed prompt>" --json   # decide → emit → verify
orion check --json                 # security + lint + format + tsc + vitest gate
```

The full fast-path guide lives in `.agents/skills/orion/SKILL.md` and
`.claude/skills/orion/SKILL.md` — read it before running any Orion command.
