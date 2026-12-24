import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

/**
 * Build-time emit step for the unified option registry. Runs AFTER `tsdown`
 * (see `package.json#build`): imports the freshly built `dist/index.mjs`,
 * reflects the full registry from the ADAPTERS PACKAGE ROOT (whose
 * devDependencies hold every reflected library), and writes
 * `dist/_meta/options.json` + `dist/_meta/schemas.json` so published
 * tarballs ship a machine-readable option manifest for agents and IDEs.
 *
 * `pathToFileURL` keeps the dynamic import Windows-safe.
 */
const adaptersRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(adaptersRoot, "dist");

const { buildUnifiedOptionRegistry, OptionRegistrySnapshotSchema } = await import(
  pathToFileURL(join(distDir, "index.mjs")).href
);

const snapshot = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
OptionRegistrySnapshotSchema.parse(snapshot);
const googleSchema = z.toJSONSchema(OptionRegistrySnapshotSchema, { io: "input" });

const metaDir = join(distDir, "_meta");
mkdirSync(metaDir, { recursive: true });
writeFileSync(join(metaDir, "options.json"), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
writeFileSync(join(metaDir, "schemas.json"), `${JSON.stringify(googleSchema, null, 2)}\n`, "utf8");
const counts = snapshot.options.reduce((acc, option) => {
  acc[option.library] = (acc[option.library] ?? 0) + 1;
  return acc;
}, {});
console.log(
  `adapters meta: wrote dist/_meta/options.json (${snapshot.options.length} options: ${JSON.stringify(counts)}) and dist/_meta/schemas.json`,
);
