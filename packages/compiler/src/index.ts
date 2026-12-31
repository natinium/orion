/**
 * @orionstack/compiler — VFS composition, guardrails, AST transforms, and
 * the clean-room base-template scaffolding for Orion-generated applications.
 *
 * Every compiler surface composes inside a `memfs` volume and flushes
 * through the guarded writer — the only code path allowed to touch real
 * disk. Task 10B adds the `ShadcnRegistryCache` + `JsxTreeEmitter` on top of
 * these foundations.
 */

// VFS + path safety
export {
  VirtualFileSystem,
  assertSafeWritePath,
  copyRealFileIntoVfs,
  createVfs,
  ensureRealDir,
  normalizeRelPath,
  walkRealDirectory,
} from "./vfs";

// Guardrails
export { isContentSame } from "./guardrails/compare";
export type { ContentCompareOptions } from "./guardrails/compare";
export { mergeEnvFile } from "./guardrails/env-merge";
export type { EnvMergeResult } from "./guardrails/env-merge";
export { flushVfsWithGuardrails } from "./guardrails/flush";
export type {
  FlushConflict,
  FlushOptions,
  FlushResult,
  PromptOverwrite,
  PromptOverwriteDecision,
} from "./guardrails/flush";
export {
  GENERATED_CANVAS_TEST_MARKER,
  PRISTINE_TRACKED_PATHS,
  sha256Hex,
} from "./guardrails/flush";

// AST helpers
export { addPluginToConfig, exportSchemaInIndex } from "./ast/config-mutator";
export { mergeCssTokens, fixSelfReferencingFontVars } from "./ast/css-vars";
export type { CssTokenSets } from "./ast/css-vars";
export {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  applyTitleToLayout,
} from "./ast/decided-theme";

// Task 10B — shadcn registry cache, pure JSX emitter, build compiler
export {
  ShadcnRegistryCache,
  collectMissingDependencies,
  defaultShadcnCacheDir,
  installShadcnComponents,
  readShadcnAliases,
  resolveShadcnStyle,
  rewriteRegistryImports,
  DEFAULT_SHADCN_STYLE,
  SHADCN_REGISTRY_BASE_URL,
  type InstallShadcnComponentsResult,
  type ShadcnAliases,
  type ShadcnCacheFetchResult,
  type ShadcnCacheOptions,
  type ShadcnRegistryPayload,
} from "./shadcn-cache";
// Task 11C STEP 3 — the universal attribute-grammar + Path B slot emitters.
export { mergeRequiredDependencies, createEmitterVfs } from "./deps-merge";
export {
  emitAttributeUiTree,
  type EmitAttributeTreeOptions,
  type EmitAttributeTreeResult,
} from "./ast/attribute-grammar-emitter";
export { emitPathBSlotSkeleton } from "./ast/path-b-slot-emitter";
export {
  restyleExistingProject,
  type RestyleOptions,
  type RestyleResult,
} from "./surgical/restyle";
export { patchAstSlot, type PatchSlotOptions, type PatchSlotResult } from "./surgical/ast-patcher";
export {
  compileAttributeTree,
  waitForHmrWave,
  type CompileAttributeTreeOptions,
  type CompileAttributeTreeResult,
  type CompileStageTimings,
  type CompileTimingsMs,
  type WaitForHmrWaveOptions,
  type WaveFlushEvent,
} from "./build-compiler";

// Asset resolution & formatting (Task 11A: overlay-free official composition)
export {
  BINARY_SCAFFOLD_EXTENSIONS,
  isBinaryScaffoldAsset,
  resolveWorkspaceRoot,
} from "./templates-loader";
export { formatPathsWithOxfmt, type OxfmtFormatResult } from "./format";

// Task 10D — official create-next-app scaffold driver + pinned manifest
export {
  CREATE_NEXT_APP_PACKAGE,
  OFFICIAL_CREATE_NEXT_APP_VERSION,
  REQUIRED_CNA_FLAGS,
  officialCnaFlags,
  resolveCreateNextAppBin,
  runOfficialCreateNextApp,
  type CreateNextAppRunOptions,
  type CreateNextAppRunResult,
  type CreateNextAppRunner,
} from "./scaffold/create-next-app";
export { BASE_ENGINES, ORION_TS_COMPILER_OPTIONS } from "./scaffold/manifest";

// Task 11A — official shadcn CLI driver (empirically verified contract)
export {
  OFFICIAL_SHADCN_VERSION,
  SHADCN_BASES,
  SHADCN_PRESET_STYLES,
  resolveShadcnBin,
} from "./scaffold/shadcn-cli";

// Compilers
export {
  INIT_RECIPE_CHAIN,
  compileInit,
  initRecipeOptions,
  resolveBuiltinRecipesDir,
  runInitRecipeChain,
} from "./compilers/init-compiler";
export type { InitOptions, InitResult, ScaffoldOutcome } from "./compilers/init-compiler";

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";
