/**
 * @orionstack/registry — capability schemas, offline search, and presets.
 *
 * The closed registry of Orion capabilities (input schemas + metadata), an
 * offline ranked search engine, the version-prefixed base62 preset packer,
 * and the meta-manifest codegen published to `dist/_meta/`.
 */

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";

// Capability definitions
export { defineCapability } from "./define-capability";
export type {
  CapabilityCategory,
  CapabilityCommand,
  CapabilityDefinition,
  CapabilityId,
  DryRunStrategy,
} from "./define-capability";
export { CAPABILITY_LIST, CAPABILITY_MAP, getCapability } from "./capabilities";
export { featureCrudCapability } from "./capabilities/feature-crud";
export { uiCardCapability } from "./capabilities/ui-card";
export { uiTableCapability } from "./capabilities/ui-table";

// Offline search & schema projection
export { getCapabilitySchema, searchCapabilities } from "./search";
export type { CapabilitySchemaInfo, CapabilitySearchResult } from "./search";

// Presets
export {
  PRESET_DBS,
  PRESET_DEPLOYS,
  PRESET_FONTS,
  PRESET_MAX_PACKED_VALUE,
  PRESET_RADII,
  PRESET_STYLES,
  PRESET_THEMES,
  PRESET_TOTAL_COMBINATIONS,
  decodePreset,
  encodePreset,
} from "./preset";
export type {
  PresetDb,
  PresetDeploy,
  PresetFont,
  PresetRadius,
  PresetSelection,
  PresetStyle,
  PresetTheme,
} from "./preset";

// Meta manifest codegen
export { buildRegistryMeta } from "./build-meta";
export type { RegistryCommandMeta, RegistryMeta, RegistrySchemasMeta } from "./build-meta";
