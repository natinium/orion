import MiniSearch from "minisearch";
import { OrionError } from "@orionstack/core";
import { z } from "zod";
import { CAPABILITY_LIST } from "./capabilities";
import { getCapability } from "./capabilities";
import type { CapabilityId } from "./define-capability";

/**
 * Offline capability search engine. Zero network: the whole registry fits
 * in a handful of documents, so a single MiniSearch index built at module
 * load gives instant, deterministic, ranked results on every surface
 * (CLI `orion search`, agent harnesses, docs).
 */

/** Ranked search hit returned by {@link searchCapabilities}. */
export interface CapabilitySearchResult {
  readonly command: string;
  readonly description: string;
  readonly id: CapabilityId;
  readonly score: number;
}

/** Document shape indexed by MiniSearch (`tags` flattened to a string). */
interface IndexedCapability {
  readonly command: string;
  readonly description: string;
  readonly id: CapabilityId;
  readonly tags: string;
}

const searchIndex = new MiniSearch<IndexedCapability>({
  fields: ["id", "command", "description", "tags"],
  storeFields: ["command", "description"],
  searchOptions: {
    boost: { id: 3, command: 2, tags: 2, description: 1 },
    fuzzy: 0.2,
    prefix: true,
  },
});

searchIndex.addAll(
  CAPABILITY_LIST.map((capability) => ({
    command: capability.command,
    description: capability.description,
    id: capability.id,
    tags: capability.tags.join(" "),
  })),
);

/**
 * Ranks capabilities against `query` across ids, commands, descriptions,
 * and tags. Empty/whitespace queries return `[]` (never the whole registry —
 * callers decide what to show for a blank search).
 */
export function searchCapabilities(query: string, limit = 5): CapabilitySearchResult[] {
  const trimmed = query.trim();
  if (trimmed === "") {
    return [];
  }
  const hits = searchIndex.search(trimmed).slice(0, limit);
  return hits.flatMap((hit) => {
    const capability = CAPABILITY_LIST.find((entry) => entry.id === hit.id);
    if (!capability) {
      throw new OrionError(`Search index returned unknown capability "${String(hit.id)}".`, {
        code: "MANIFEST_CORRUPT",
        details: { capability: String(hit.id) },
      });
    }
    return [
      {
        command: capability.command,
        description: capability.description,
        id: capability.id,
        score: hit.score,
      },
    ];
  });
}

/** JSON Schema (draft 2020-12) projection of one capability's input. */
export interface CapabilitySchemaInfo {
  readonly command: string;
  readonly description: string;
  readonly id: CapabilityId;
  readonly jsonSchema: Record<string, unknown>;
}

/**
 * Returns the capability metadata plus its input JSON Schema — the exact
 * shape published to `dist/_meta/schemas.json` for agents and IDEs.
 */
export function getCapabilitySchema(id: string): CapabilitySchemaInfo {
  const capability = getCapability(id);
  return {
    command: capability.command,
    description: capability.description,
    id: capability.id,
    jsonSchema: z.toJSONSchema(capability.schema, { io: "input" }) as Record<string, unknown>,
  };
}
