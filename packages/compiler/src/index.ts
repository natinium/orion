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

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";
