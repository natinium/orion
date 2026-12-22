import type { z } from "zod";

/**
 * Stable ids of the built-in Orion capabilities. The union is closed: adding
 * a capability is a breaking registry change that must bump the package
 * version and ship under the append-only contract.
 */
export type CapabilityId = "feature.crud" | "ui.table" | "ui.card";

/** CLI command that triggers a capability (`orion <command>`). */
export type CapabilityCommand = "g feature" | "ui table" | "ui card";

/** Capability grouping surfaced by `orion search` and the meta manifest. */
export type CapabilityCategory = "feature" | "ui";

/**
 * How a capability previews its writes. Every built-in capability composes
 * in-memory (VFS) first and diffs against the project — there is no
 * direct-to-disk path, so `--dry-run`/`--diff` are always faithful.
 */
export type DryRunStrategy = "vfs-diff";

/**
 * A schema-driven capability definition — the single registration point for
 * every Orion generator. The Zod schema is the contract consumed by the
 * CLI (`--json` help), the MCP meta manifest (`z.toJSONSchema`), and the
 * compiler (blueprint validation before any file is written).
 */
export interface CapabilityDefinition<TSchema extends z.ZodType = z.ZodType> {
  /** Stable capability id (e.g. `feature.crud`). */
  readonly id: CapabilityId;
  /** CLI command that triggers the capability (e.g. `g feature`). */
  readonly command: CapabilityCommand;
  /** Grouping used by search facets and the meta manifest. */
  readonly category: CapabilityCategory;
  /** Search keywords surfaced by the offline MiniSearch engine. */
  readonly tags: readonly string[];
  /** Human-facing description indexed by the offline search engine. */
  readonly description: string;
  /** Zod v4 input schema validated before compilation starts. */
  readonly schema: TSchema;
  /** How the capability previews its writes; always `vfs-diff` today. */
  readonly dryRunStrategy: DryRunStrategy;
}

/**
 * Declares an Orion capability. Identity-only helper: it attaches no runtime
 * behavior, but gives every definition the exact `CapabilityDefinition`
 * shape so malformed registrations fail typechecking, not the CLI.
 */
export function defineCapability<TSchema extends z.ZodType>(
  definition: CapabilityDefinition<TSchema>,
): CapabilityDefinition<TSchema> {
  return definition;
}
