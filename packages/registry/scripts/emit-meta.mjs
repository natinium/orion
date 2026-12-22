import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Build-time emit step for the registry meta manifest. Runs AFTER `tsdown`
 * (see `package.json#build`): imports the freshly built `dist/index.mjs`,
 * serializes the pure `buildRegistryMeta` payload, and writes
 * `dist/_meta/commands.json` + `dist/_meta/schemas.json`. Keeping the logic
 * in `src/build-meta.ts` (tested) makes this script a trivial file writer.
 */
const distDir = fileURLToPathSafe(new URL("../dist/", import.meta.url));

const { buildRegistryMeta } = await import(pathToFileURL(join(distDir, "index.mjs")).href);

const meta = buildRegistryMeta();
const metaDir = join(distDir, "_meta");
mkdirSync(metaDir, { recursive: true });
writeFileSync(
  join(metaDir, "commands.json"),
  `${JSON.stringify(meta.commands, null, 2)}\n`,
  "utf8",
);
writeFileSync(join(metaDir, "schemas.json"), `${JSON.stringify(meta.schemas, null, 2)}\n`, "utf8");
console.log("registry meta: wrote dist/_meta/commands.json and dist/_meta/schemas.json");

/** Converts a file URL to a platform path (works on POSIX and Windows). */
function fileURLToPathSafe(url) {
  return url.pathname.startsWith("/")
    ? decodeURIComponent(url.pathname).slice(process.platform === "win32" ? 1 : 0)
    : decodeURIComponent(url.pathname);
}
