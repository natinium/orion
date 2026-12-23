/**
 * @orionstack/compiler — VFS composition, guardrails, AST transforms, and
 * the sync engine for Orion-generated applications.
 *
 * Every compiler surface composes inside a `memfs` volume, validates
 * compatibility up front, and flushes through the guarded writer — the only
 * code path allowed to touch real disk.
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

// Compatibility rules
export { validateCompatibility } from "./compatibility";
export type {
  CompatibilityDependencyMap,
  CompatibilityInput,
  CompatibilityReport,
} from "./compatibility";

// Config loading
export { loadOrionConfig, resolveConfigPath } from "./config-loader";
export type { LoadedOrionConfig, RuntimeOrionConfig } from "./config-loader";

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

// AST helpers
export { addPluginToConfig, exportSchemaInIndex } from "./ast/config-mutator";
export { mergeCssTokens } from "./ast/css-vars";
export type { CssTokenSets } from "./ast/css-vars";

// Asset resolution & formatting
export {
  TEMPLATE_COPY_EXCLUDES,
  resolveOrionNextSrc,
  resolveTemplateRoot,
  resolveWorkspaceRoot,
} from "./templates-loader";
export { formatPathsWithOxfmt } from "./format";

// Compilers
export { compileInit } from "./compilers/init-compiler";
export type { InitOptions, InitResult } from "./compilers/init-compiler";
export { compileFeature } from "./compilers/feature-compiler";
export type { FeatureCompileOptions, FeatureCompileResult } from "./compilers/feature-compiler";
export { compileUiCard, compileUiTable } from "./compilers/ui-compiler";
export type { UiCompileOptions, UiCompileResult } from "./compilers/ui-compiler";

// Sync & eject
export { extractFeatureToolDescriptors, runSync } from "./sync";
export type { DrizzleUnsafeChange, SyncOptions, SyncResult } from "./sync";
export { runEject } from "./eject";
export type { EjectOptions, EjectResult } from "./eject";

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";
