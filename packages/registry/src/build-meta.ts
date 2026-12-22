import { CAPABILITY_LIST } from "./capabilities";
import { z } from "zod";

/** One entry of `dist/_meta/commands.json`. */
export interface RegistryCommandMeta {
  readonly category: string;
  readonly command: string;
  readonly description: string;
  readonly id: string;
  readonly tags: readonly string[];
}

/** Shape of `dist/_meta/schemas.json` (capability id → JSON Schema). */
export type RegistrySchemasMeta = Readonly<Record<string, Record<string, unknown>>>;

/** Everything published under `dist/_meta/` for agents and IDEs. */
export interface RegistryMeta {
  readonly commands: readonly RegistryCommandMeta[];
  readonly schemas: RegistrySchemasMeta;
}

/**
 * Builds the meta manifest published beside the package build output:
 * `commands.json` (id/command/category/description/tags) and `schemas.json`
 * (Zod v4 input JSON Schemas). Kept as a pure function so the build-time
 * emit script stays a trivial file writer and tests cover the content.
 */
export function buildRegistryMeta(): RegistryMeta {
  return {
    commands: CAPABILITY_LIST.map((capability) => ({
      category: capability.category,
      command: capability.command,
      description: capability.description,
      id: capability.id,
      tags: [...capability.tags],
    })),
    schemas: Object.fromEntries(
      CAPABILITY_LIST.map((capability) => [
        capability.id,
        z.toJSONSchema(capability.schema, { io: "input" }) as Record<string, unknown>,
      ]),
    ),
  };
}
