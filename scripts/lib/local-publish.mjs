/**
 * Shared publish plumbing for the local Verdaccio workflows
 * (`scripts/local-registry.mjs` + `scripts/install-local.mjs`).
 *
 * ROOT-CAUSE FIX (Task 10C-Fix): `npm publish` does NOT rewrite pnpm
 * `workspace:*` dependency protocols (only `pnpm publish` does), so packages
 * published straight from the worktree asked npm to resolve
 * `"@orionstack/core": "workspace:*"` — npm's idealTree build dies on the
 * unsupported protocol with a silent exit 1, breaking both `npm install -g
 * @orionstack/cli` (install-local) and `npx @orionstack/cli` (dev:registry).
 *
 * The fix stages every package through `npm pack` → extract → rewrite the
 * workspace protocols to the real workspace versions → publish the staged
 * directory. The worktree is never mutated, and the staged tarball content
 * is identical to what `npm publish` would have shipped.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEP_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];

/**
 * Rewrites pnpm workspace protocols in a package manifest into real semver.
 * Pure function — exported for unit tests.
 *
 * - `workspace:*`  → exact version
 * - `workspace:^`  → `^version`
 * - `workspace:~`  → `~version`
 * - `workspace:x`  → exact version (any other specifier)
 * - Unknown `workspace:` target package → throws (fail loud, never ship
 *   an unresolvable protocol into a registry).
 */
export function rewriteWorkspaceDeps(packageJson, resolveVersion) {
  const rewritten = { ...packageJson };
  for (const field of DEP_FIELDS) {
    const deps = packageJson[field];
    if (deps === undefined) continue;
    const nextDeps = { ...deps };
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue;
      const localVersion = resolveVersion(name);
      if (localVersion === undefined) {
        throw new Error(
          `workspace protocol target ${name} is not a workspace package — cannot rewrite ${spec}`,
        );
      }
      const prefix = spec.slice("workspace:".length);
      nextDeps[name] =
        prefix === "^" ? `^${localVersion}` : prefix === "~" ? `~${localVersion}` : localVersion;
    }
    rewritten[field] = nextDeps;
  }
  return rewritten;
}

/** Reads the workspace version of a package by name (e.g. "@orionstack/core"). */
export function makeWorkspaceVersionResolver(workspaceRoot) {
  const versions = new Map();
  const packagesDir = join(workspaceRoot, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(packagesDir, entry.name, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name === "string" && typeof manifest.version === "string") {
        versions.set(manifest.name, manifest.version);
      }
    }
  }
  return (name) => versions.get(name);
}

/** Runs a command, buffered; shell only on Windows (.cmd resolution). */
function runShell(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
    ...options,
  });
  return {
    ok: result.status === 0,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
    output: `${(result.stdout ?? "").trim()}${(result.stderr ?? "").trim()}`.trim(),
    status: result.status,
  };
}

/**
 * Stages one workspace package for registry publication without touching
 * the worktree: `npm pack` → extract the tarball → rewrite workspace
 * protocols → returns the staged directory for `npm publish <dir>`.
 */
export function stagePackageForPublish({ workspaceRoot, packageDir, stagingRoot, run = runShell }) {
  const pack = run("npm", ["pack", "--json", "--pack-destination", stagingRoot], {
    cwd: packageDir,
  });
  if (!pack.ok) {
    throw new Error(`npm pack ${packageDir} failed:\n${pack.output.slice(-2000)}`);
  }
  const packJson = JSON.parse(pack.stdout);
  const tarball = join(stagingRoot, packJson[0].filename);
  const stagedDir = join(
    stagingRoot,
    `staged-${packJson[0].name.replace("@", "").replace("/", "-")}-${packJson[0].version}`,
  );
  const extract = run("tar", ["-xzf", tarball, "-C", stagingRoot]);
  if (!extract.ok) {
    throw new Error(`tar extract ${packJson[0].filename} failed:\n${extract.output.slice(-2000)}`);
  }
  // npm tarballs always unpack into a `package/` top-level folder.
  const extracted = join(stagingRoot, "package");
  const manifestPath = join(extracted, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const rewritten = rewriteWorkspaceDeps(manifest, makeWorkspaceVersionResolver(workspaceRoot));
  writeFileSync(manifestPath, `${JSON.stringify(rewritten, null, 2)}\n`, "utf8");
  // Rename the extracted folder so repeated staging never collides, then
  // remove the tarball to keep the staging dir small. Pure fs operations —
  // no shell `mv`/`rm`, so this stays correct on Windows.
  renameSync(extracted, stagedDir);
  rmSync(tarball, { force: true });
  const rewrittenCount = DEP_FIELDS.reduce((count, field) => {
    const before = manifest[field] ?? {};
    const after = rewritten[field] ?? {};
    return count + Object.entries(before).filter(([name, spec]) => after[name] !== spec).length;
  }, 0);
  return { stagedDir, rewrittenCount };
}

/** Sorted list of publishable package directories under packages/. */
export function publishedPackageDirs(workspaceRoot) {
  return readdirSync(join(workspaceRoot, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(workspaceRoot, "packages", name, "package.json")))
    .sort();
}
