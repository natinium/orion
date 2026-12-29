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
  const missing = requiredDeps.filter((name) => dependencies[name] === undefined);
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
  const sorted = Object.fromEntries(
    Object.keys(dependencies)
      .sort()
      .map((name) => [name, dependencies[name] as string]),
  );
  return `${JSON.stringify({ ...manifest, dependencies: sorted }, null, 2)}\n`;
}

/** Creates the standalone VFS the emitters compose into. */
export function createEmitterVfs(): VirtualFileSystem {
  return createVfs();
}
