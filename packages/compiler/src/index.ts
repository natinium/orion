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
export { mergeCssTokens } from "./ast/css-vars";
export type { CssTokenSets } from "./ast/css-vars";
export {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  decidedThemeMode,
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
export {
  createEmitterVfs,
  emitDecidedUiTree,
  generateCanvasSmokeTest,
  mergeRequiredDependencies,
  type EmitDecidedUiTreeOptions,
  type EmitWaveStage,
} from "./jsx-emitter";
export {
  compileDecidedTree,
  type CompileDecidedTreeOptions,
  type CompileDecidedTreeResult,
  type CompileTimingsMs,
  type WaveFlushEvent,
} from "./build-compiler";

// Asset resolution & formatting (Task 10D: overlay resolver, no vendored template)
export {
  BINARY_SCAFFOLD_EXTENSIONS,
  OVERLAY_FILES,
  isBinaryScaffoldAsset,
  resolveOverlayRoot,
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
export {
  BASE_DEPENDENCIES,
  BASE_DEV_DEPENDENCIES,
  BASE_ENGINES,
  BASE_SCRIPTS,
  ORION_TS_COMPILER_OPTIONS,
  PIPELINE_VERSION_OVERRIDES,
  REMOVED_OFFICIAL_DEVDEPS,
} from "./scaffold/manifest";

// Compilers
export { compileInit } from "./compilers/init-compiler";
export type { InitOptions, InitResult, ScaffoldOutcome } from "./compilers/init-compiler";

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";
