import { EXIT_CODES, OrionError } from "@orionstack/core";
import { createVfs, type VirtualFileSystem } from "./vfs";

/**
 * Pinned dependency merge (moved from the retired `jsx-emitter.ts` in
 * Task 11C STEP 3) + the shared emitter-VFS factory.
 */

/**
 * Merges `requiredNpmDeps` (exact pinned versions) into the project's
 * package.json source. Returns the merged JSON source; the caller stages it
 * via the VFS so guardrails + dry-run apply. Unknown packages throw — the
 * compiler never adds an unpinned dependency.
 */
export function mergeRequiredDependencies(
  currentPackageJson: string,
  requiredDeps: readonly string[],
  pinnedVersions: Readonly<Record<string, string>>,
): string {
  const manifest = JSON.parse(currentPackageJson) as Record<string, unknown>;
  const dependencies = {
    ...((manifest["dependencies"] ?? {}) as Record<string, string>),
  };
  const devDependencies = {
    ...((manifest["devDependencies"] ?? {}) as Record<string, string>),
  };
  // Task 11J STEP 4: a required package ALREADY carried by devDependencies
  // is provided — never duplicated into dependencies (the official
  // create-next-app canvas ships `tailwindcss` in devDependencies; the
  // shadcn payload merge used to add the PINNED version to dependencies,
  // producing the 4.3.5-in-deps vs 4.3.3-in-devDeps SPLIT kanban-phase2
  // saw). A package sitting in BOTH blocks is healed by dropping the
  // duplicate from dependencies.
  const missing = requiredDeps.filter(
    (name) => dependencies[name] === undefined && devDependencies[name] === undefined,
  );
  for (const name of missing) {
    const version = pinnedVersions[name];
    if (version === undefined) {
      throw new OrionError(`No pinned version known for required dependency "${name}".`, {
        code: "CONFIG_INVALID",
        details: { dependency: name },
        exitCode: EXIT_CODES.RUNTIME_ERROR,
      });
    }
    dependencies[name] = version;
  }
  const dedupedDependencies = Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => devDependencies[name] === undefined),
  );
  const sorted = Object.fromEntries(
    Object.keys(dedupedDependencies)
      .sort()
      .map((name) => [name, dedupedDependencies[name] as string]),
  );
  return `${JSON.stringify({ ...manifest, dependencies: sorted }, null, 2)}\n`;
}

/** Creates the standalone VFS the emitters compose into. */
export function createEmitterVfs(): VirtualFileSystem {
  return createVfs();
}
