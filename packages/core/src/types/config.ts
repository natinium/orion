import type { WebFrameworkId } from "./adapters";
import type { InferOrionTypes } from "./infer";
import type { OrionPlugin } from "./plugin";

/** Identity of the generated application. */
export interface OrionAppIdentity {
  readonly name: string;
  readonly slug: string;
}

/** Author-facing Orion config shape accepted by {@link defineOrionConfig}. */
export interface OrionConfigInput<
  TPlugins extends readonly OrionPlugin[] = readonly OrionPlugin[],
> {
  readonly app: OrionAppIdentity;
  readonly db: "libsql" | "postgres";
  readonly deploy: "vercel" | "docker";
  readonly framework: WebFrameworkId;
  readonly plugins: TPlugins;
}

/** Fully typed Orion config carrying the phantom merged inference payload. */
export interface OrionConfig<TPlugins extends readonly OrionPlugin[] = readonly OrionPlugin[]> {
  /** Phantom merged inference across every plugin (always `undefined` at runtime). */
  readonly $Infer: InferOrionTypes<TPlugins>;
  readonly app: OrionAppIdentity;
  readonly db: "libsql" | "postgres";
  readonly deploy: "vercel" | "docker";
  readonly framework: WebFrameworkId;
  readonly plugins: TPlugins;
}

/**
 * Declares an Orion application config. The `const` type parameter keeps the
 * plugins array a precise tuple, so `$Infer` merges stay exact and never
 * degrade into a widened `OrionPlugin[]`.
 */
export function defineOrionConfig<const TPlugins extends readonly OrionPlugin[]>(
  config: OrionConfigInput<TPlugins>,
): OrionConfig<TPlugins> {
  return {
    $Infer: undefined as unknown as InferOrionTypes<TPlugins>,
    app: config.app,
    db: config.db,
    deploy: config.deploy,
    framework: config.framework,
    plugins: config.plugins,
  };
}
