import type { OrionToolDescriptor } from "@orionstack/next";

/**
 * Descriptor-shape guard for exported arrays in feature mcp modules.
 * Features export `<camel>ToolDescriptors` arrays; everything else
 * (register functions, zod schemas) is filtered out.
 */
function isDescriptorList(value: unknown): value is OrionToolDescriptor[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { name?: unknown }).name === "string" &&
        typeof (entry as { description?: unknown }).description === "string" &&
        typeof (entry as { inputSchemaJson?: unknown }).inputSchemaJson === "object",
    )
  );
}

/**
 * Aggregates the descriptor lists exported by EVERY feature mcp module, in
 * the same sorted order the sync engine writes the generated registry.
 * `import.meta.glob` is vite-native (works under vitest and Next alike) and
 * picks up new features automatically — `orion g feature` + `orion sync`
 * never require test edits.
 */
const featureMcpModules = import.meta.glob<{ [key: string]: unknown }>("../../features/*/mcp.ts");

export async function liveFeatureToolDescriptors(): Promise<OrionToolDescriptor[]> {
  const live: OrionToolDescriptor[] = [];
  const paths = Object.keys(featureMcpModules).sort();
  for (const path of paths) {
    const loader = featureMcpModules[path];
    if (loader === undefined) {
      continue;
    }
    const moduleExports = await loader();
    for (const value of Object.values(moduleExports)) {
      if (isDescriptorList(value)) {
        live.push(...value);
      }
    }
  }
  return live;
}
