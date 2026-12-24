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
  mergeRequiredDependencies,
  type EmitDecidedUiTreeOptions,
} from "./jsx-emitter";
export {
  compileDecidedTree,
  type CompileDecidedTreeOptions,
  type CompileDecidedTreeResult,
} from "./build-compiler";

// Asset resolution & formatting
export {
  TEMPLATE_COPY_EXCLUDES,
  resolveTemplateRoot,
  resolveWorkspaceRoot,
} from "./templates-loader";
export { formatPathsWithOxfmt } from "./format";

// Compilers
export { compileInit } from "./compilers/init-compiler";
export type { InitOptions, InitResult } from "./compilers/init-compiler";

// Package identity
export { ORION_PACKAGE_NAME, ORION_VERSION } from "./identity";
