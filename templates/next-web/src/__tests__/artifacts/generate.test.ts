import { computeToolDescriptorHash } from "@orionstack/next";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { aiCatalog } from "@/lib/ai/catalog";
import { mcpToolDescriptors as committedMcpRegistry } from "../../../.orion/generated/mcp-registry";
import { catalogRegistry as committedCatalogRegistry } from "../../../.orion/generated/catalog-registry";
import { liveFeatureToolDescriptors } from "../helpers/feature-descriptors";

/**
 * MCP artifact pipeline verification.
 *
 * `orion sync` is the single artifact generator for
 * `.orion/generated/mcp-registry.ts`, `.orion/generated/catalog-registry.ts`
 * and `.orion/mcp-lock.json`. This suite VERIFIES the committed artifacts
 * against the live descriptor modules (discovered across ALL features, so
 * `orion g feature` + `orion sync` never require test edits) — exactly the
 * contract `/api/mcp` enforces at startup and the security suite relies on.
 */

// Anchor to the test file itself: the suite must locate the committed
// artifacts whether vitest runs from the template package dir (turbo test)
// or from the repo root projects runner (vitest run --coverage), where
// process.cwd() is the repo root instead of the package dir.
const TEMPLATE_ROOT = path.resolve(import.meta.dirname, "../../..");
const LOCK_PATH = path.join(TEMPLATE_ROOT, ".orion/mcp-lock.json");

describe("mcp lockfile artifacts", () => {
  it("committed registry exposes exactly the live zod-derived descriptors", async () => {
    const committed = committedMcpRegistry.map((tool) => ({
      description: tool.description,
      inputSchemaJson: tool.inputSchemaJson,
      name: tool.name,
    }));
    const live = (await liveFeatureToolDescriptors()).map((tool) => ({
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

  it("committed lockfile digests pin every live descriptor", async () => {
    const committed = JSON.parse(readFileSync(LOCK_PATH, "utf8")) as Record<string, string>;
    const live = await liveFeatureToolDescriptors();
    const expected = Object.fromEntries(
      live.map((tool) => [tool.name, computeToolDescriptorHash(tool)]),
    );
    expect(committed).toEqual(expected);
  });

  it("descriptor JSON schemas are structural JSON Schema objects", () => {
    for (const tool of committedMcpRegistry) {
      const schema = tool.inputSchemaJson as Record<string, unknown>;
      expect(schema.type).toBe("object");
      expect(schema.properties).toBeTypeOf("object");
    }
  });
});
