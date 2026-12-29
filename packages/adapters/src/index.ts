/**
 * `@orionstack/adapters` — Per-Library Option Reflectors + the unified
 * Google-Decisions-compliant option registry.
 *
 * Options are reflected from REAL installed libraries (`shadcn` preset
 * axes, Tailwind v4 utility scales, TanStack `.d.ts` flags, Next.js config
 * declarations, any Zod schema), validated against the Google Decisions
 * contract, and narrowed to task-relevant questions with 2-Tier MiniSearch.
 * Zero hand-written shadow enums ship anywhere in Orion.
 */

// Unified option contract
export type {
  LibraryVersions,
  OptionAdapter,
  OptionCategory,
  OptionKind,
  OptionLibrary,
  OptionRegistrySnapshot,
  UnifiedOption,
} from "./types";

// Google Decisions API contract
export {
  GOOGLE_KEY_PATTERN,
  MAX_CRITERIA,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_KEY_LENGTH,
  MAX_OPTION_LABEL_LENGTH,
  MIN_CRITERIA,
  OTHER_OPTION_LABEL,
  serializeForAiSdkDecide,
  serializeForGoogleDecisions,
  serializeOptionsForAiSdkDecide,
  serializeOptionsForGoogleDecisions,
  toGoogleKey,
  validateGoogleQuestion,
  type AiSdkQuestion,
  type GoogleQuestion,
} from "./google-contract";

// Per-library adapters
export {
  extractShadcnOptions,
  fetchLiveShadcnMeta,
  createShadcnAdapter,
  SHADCN_SNAPSHOT_META,
  WIRED_SHADCN_AXES,
  type ShadcnMeta,
} from "./adapters/shadcn";
export {
  createTailwindAdapter,
  extractTailwindOptions,
  detectDarkModeSupport,
  detectRadiusToken,
  DENSITY_UTILITY_MAP,
} from "./adapters/tailwind";
export {
  createTanstackFormAdapter,
  createTanstackTableAdapter,
  WIRED_FORM_KEYS,
  WIRED_TABLE_KEYS,
} from "./adapters/tanstack";
export { BLOCKLISTED_NEXT_KEYS, createNextjsAdapter } from "./adapters/nextjs";
export {
  answersToTypedObject,
  zodSchemaToOptions,
  type ZodReflectOptions,
} from "./adapters/zod-reflector";

// Shared .d.ts inspection plumbing
export {
  extractDecidableProperties,
  extractLiteralUnion,
  findInterfaceDeclarationFiles,
  isCallbackProperty,
  loadDeclarationSourceFile,
  resolvePackageTypesFile,
  type DtsPropertyOption,
} from "./adapters/dts-inspect";

// Version resolution
export {
  NEXT_FALLBACK_VERSION,
  resolveInstalledVersion,
  resolvePackageRoot,
  requireInstalledVersion,
} from "./versions";

// Unified registry + search
export {
  buildUnifiedOptionRegistry,
  buildUnifiedOptionRegistryOnline,
  createOptionSearch,
  defaultAdapters,
  OptionRegistrySnapshotSchema,
  type BuildRegistryOptions,
  type OptionSearchHit,
} from "./registry";

// 2-Tier narrowing
export {
  DEFAULT_MAX_QUESTIONS,
  narrowOptionsForTask,
  type NarrowedOptions,
  type NarrowOptionsForTaskOptions,
} from "./narrow";

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";

// Task 11C STEP 1 — upstream shadcn catalog reflection + narrowing.
export {
  loadShadcnCatalog,
  narrowShadcnCatalog,
  candidatesToQuestions,
  catalogQuestionKey,
  SHADCN_CMP_KEY_PREFIX,
  SHADCN_CATALOG_ANCHORS,
  type ShadcnCatalog,
  type ShadcnCatalogItem,
  type NarrowedCatalogCandidate,
} from "./adapters/shadcn-catalog";
