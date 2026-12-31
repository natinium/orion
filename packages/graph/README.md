# @orionstack/graph

Orion's fast embedded codebase indexer — `oxc-parser` + `unrs-resolver` +
`graphology`. Zero `node-gyp`, prebuilt N-API bindings, `<100ms` cold and
`<10ms` warm (SHA-256 incremental `.orion/graph.json` cache).

- `inspectProjectConventions(root)` — brownfield convention matrix
  (package manager, router/appDir, import alias, Tailwind v3/v4, existing
  `components.json` + primitives, linters/scripts).
- `buildProjectGraph(root, { save })` — read-only by default; writes the
  cache only when explicitly asked. PageRank central files + reverse-BFS
  impacted-file sets + `InsertionSlot[]` landmarks.
