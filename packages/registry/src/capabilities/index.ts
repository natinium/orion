import { OrionError } from "@orionstack/core";
import type { CapabilityDefinition } from "../define-capability";
import type { CapabilityId } from "../define-capability";
import { featureCrudCapability } from "./feature-crud";
import { uiCardCapability } from "./ui-card";
import { uiTableCapability } from "./ui-table";

/**
 * The closed capability registry. Ordering is presentation-order only; the
 * map is the canonical lookup for every registry consumer.
 */
export const CAPABILITY_LIST: readonly CapabilityDefinition[] = [
  featureCrudCapability,
  uiTableCapability,
  uiCardCapability,
];

/** Capability id → definition lookup (exhaustive over `CapabilityId`). */
export const CAPABILITY_MAP: ReadonlyMap<CapabilityId, CapabilityDefinition> = new Map(
  CAPABILITY_LIST.map((capability) => [capability.id, capability]),
);

/** Resolves a capability definition by id, or throws `CONFIG_INVALID`. */
export function getCapability(id: string): CapabilityDefinition {
  const capability = CAPABILITY_MAP.get(id as CapabilityId);
  if (!capability) {
    throw new OrionError(`Unknown capability "${id}".`, {
      code: "CONFIG_INVALID",
      details: { capability: id, available: CAPABILITY_LIST.map((entry) => entry.id) },
      fixCommand: "Run `orion search <query>` to list available capabilities.",
    });
  }
  return capability;
}
