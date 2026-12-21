import { computeToolDescriptorHash } from "@orionstack/next";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { computeTodoToolLockfile, todoToolDescriptors } from "@/features/todos/mcp";
import { aiCatalog } from "@/lib/ai/catalog";
import { mcpToolDescriptors as committedMcpRegistry } from "../../../.orion/generated/mcp-registry";
import { catalogRegistry as committedCatalogRegistry } from "../../../.orion/generated/catalog-registry";

/**
 * MCP artifact pipeline.
 *
 * With `ORION_WRITE_MCP_ARTIFACTS=1` this suite REGENERATES
 * `.orion/generated/mcp-registry.ts`, `.orion/generated/catalog-registry.ts`
 * and `.orion/mcp-lock.json` from the live descriptors (zod schemas are the
 * single source of truth), then runs oxfmt over the written files — the same
 * final pass `orion sync` performs. Without the flag it VERIFIES the
 * committed artifacts match the live descriptors semantically (module-level
 * `toEqual`, so the reviewable registry files stay oxfmt-formatted), which is
 * exactly the contract `/api/mcp` enforces at startup and the security suite
 * relies on.
 */

// Anchor to the test file itself: the suite must locate the committed
// artifacts whether vitest runs from the template package dir (turbo test)
// or from the repo root projects runner (vitest run --coverage), where
// process.cwd() is the repo root instead of the package dir.
const TEMPLATE_ROOT = path.resolve(import.meta.dirname, "../../..");
const REGISTRY_PATH = path.join(TEMPLATE_ROOT, ".orion/generated/mcp-registry.ts");
const CATALOG_REGISTRY_PATH = path.join(TEMPLATE_ROOT, ".orion/generated/catalog-registry.ts");
const LOCK_PATH = path.join(TEMPLATE_ROOT, ".orion/mcp-lock.json");

function registrySource(): string {
  const entries = todoToolDescriptors
    .map((tool) => {
      const name = JSON.stringify(tool.name);
      const description = JSON.stringify(tool.description);
      const schema = JSON.stringify(tool.inputSchemaJson, null, 2)
        .split("\n")
        .map((line, index) => (index === 0 ? line : `    ${line}`))
        .join("\n");
      return `  {\n    name: ${name},\n    description: ${description},\n    inputSchemaJson: ${schema},\n  },`;
    })
    .join("\n");
  return [
    "/**",
    " * GENERATED FILE — do not edit by hand.",
    " * Regenerate with: `ORION_WRITE_MCP_ARTIFACTS=1 pnpm vitest run src/__tests__/artifacts`",
    " * Source of truth: src/features/todos/mcp.ts (zod schemas via z.toJSONSchema).",
    " */",
    'import type { OrionToolDescriptor } from "@orionstack/next";',
    "",
    "export const mcpToolDescriptors = [",
    entries,
    "] as const satisfies readonly OrionToolDescriptor[];",
    "",
  ].join("\n");
}

function catalogRegistrySource(): string {
  const entries = Object.entries(aiCatalog.data.components ?? {})
    .map(([name, entry]) => {
      return `  ${JSON.stringify(name)}: { id: ${JSON.stringify(entry?.id)}, description: ${JSON.stringify(
        entry?.description,
      )} },`;
    })
    .join("\n");
  return [
    "/**",
    " * GENERATED FILE — do not edit by hand.",
    " * Regenerate with: `ORION_WRITE_MCP_ARTIFACTS=1 pnpm vitest run src/__tests__/artifacts`",
    " * Source of truth: src/lib/ai/catalog.ts (defineCatalog).",
    " */",
    "",
    "export interface CatalogRegistryEntry {",
    "  readonly description: string;",
    "  readonly id: string;",
    "}",
    "",
    "export const catalogRegistry: Readonly<Record<string, CatalogRegistryEntry>> = {",
    entries,
    "};",
    "",
  ].join("\n");
}

function lockSource(): string {
  return JSON.stringify(computeTodoToolLockfile(), null, 2) + "\n";
}

beforeAll(() => {
  if (process.env.ORION_WRITE_MCP_ARTIFACTS === "1") {
    writeFileSync(REGISTRY_PATH, registrySource());
    writeFileSync(CATALOG_REGISTRY_PATH, catalogRegistrySource());
    writeFileSync(LOCK_PATH, lockSource());
    // `orion sync` final pass: generated TS must be oxfmt-clean so repo-wide
    // `format:check` stays green after regeneration.
    execSync(`pnpm exec oxfmt --write ${REGISTRY_PATH} ${CATALOG_REGISTRY_PATH}`, {
      cwd: TEMPLATE_ROOT,
      stdio: "pipe",
    });
  }
});

describe("mcp lockfile artifacts", () => {
  it("committed registry exposes exactly the live zod-derived descriptors", () => {
    const committed = committedMcpRegistry.map((tool) => ({
      description: tool.description,
      inputSchemaJson: tool.inputSchemaJson,
      name: tool.name,
    }));
    const live = todoToolDescriptors.map((tool) => ({
      description: tool.description,
      inputSchemaJson: tool.inputSchemaJson,
      name: tool.name,
    }));
    expect(committed).toEqual(live);
  });

  it("committed catalog registry matches defineCatalog output", () => {
    const live = Object.fromEntries(
      Object.entries(aiCatalog.data.components ?? {}).map(([name, entry]) => [
        name,
        { description: entry?.description, id: entry?.id },
      ]),
    );
    expect(committedCatalogRegistry).toEqual(live);
  });

  it("committed lockfile digests pin every live descriptor", () => {
    const committed = JSON.parse(readFileSync(LOCK_PATH, "utf8")) as Record<string, string>;
    const live = computeTodoToolLockfile();
    expect(committed).toEqual(live);
    for (const tool of todoToolDescriptors) {
      // Digests must be reproducible across machines (canonical JSON).
      expect(computeToolDescriptorHash(tool)).toBe(committed[tool.name]);
    }
  });

  it("descriptor JSON schemas are structural JSON Schema objects", () => {
    for (const tool of todoToolDescriptors) {
      const schema = tool.inputSchemaJson as Record<string, unknown>;
      expect(schema.type).toBe("object");
      expect(schema.properties).toBeTypeOf("object");
    }
  });
});
