import { ORION_PLUGIN_SOFT_CAP } from "../constants";
import type { OrionPlugin } from "./plugin";

/**
 * The `$Infer` type engine.
 *
 * Design goals (from the Orion architecture invariants):
 * 1. **No TS2590** — buckets stay shallow and merges stay flat; we never
 *    build giant union types that exceed TypeScript's serialization limits.
 * 2. **No V8 stack overflows** — the merge is a bounded tail-recursive tuple
 *    walker that stops cleanly at {@link ORION_PLUGIN_SOFT_CAP} depth.
 * 3. **No TS4023 declaration bleed** — merged buckets resolve to concrete
 *    structural object types, so `tsc --declaration` never has to reference
 *    a name it cannot import.
 * 4. **No client variance collapse** — client actions are merged from the
 *    paired server plugins of a preserved tuple, never from a widened array.
 */

/** True when `T` is the `any` type. */
export type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * Neutralizes inference poisoning: an `any`-typed bucket degrades to `{}` so
 * one untyped plugin can never wipe out the other plugins' contributions.
 */
export type SafeObj<T> = IsAny<T> extends true ? {} : T extends object ? T : {};

/** Converts a union of object types into their intersection. */
export type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

/**
 * The five shallow, isolated inference buckets every Orion plugin contributes
 * to. Keeping them top-level (instead of nested) is what keeps declaration
 * emit small and serialization-safe.
 */
export interface OrionPluginInference<
  TSchema = {},
  TApi = {},
  TMcp = {},
  TCatalog = {},
  TClient = {},
> {
  readonly api: TApi;
  readonly catalog: TCatalog;
  readonly client: TClient;
  readonly mcp: TMcp;
  readonly schema: TSchema;
}

/** Union of the five inference bucket keys. */
export type OrionInferenceBucketKey = keyof OrionPluginInference;

/** Merges one plugin's bucket entry into the accumulated bucket (later wins). */
type MergeBucketEntry<TAcc, TEntry> = {
  [TKey in keyof TAcc | keyof TEntry]: TKey extends keyof TEntry
    ? TEntry[TKey]
    : TKey extends keyof TAcc
      ? TAcc[TKey]
      : never;
};

/**
 * Bounded tail-recursive tuple walker that merges the given bucket across
 * every plugin in order.
 *
 * - Stops cleanly once `TDepth["length"]` reaches {@link ORION_PLUGIN_SOFT_CAP}.
 * - Passes each contribution through {@link SafeObj} so `any` cannot poison
 *   the merged bucket.
 * - Non-tuple arrays (a widened `OrionPlugin[]`) degrade to the empty
 *   accumulator instead of collapsing into a broken union.
 */
export type MergePluginBucket<
  TPlugins extends readonly OrionPlugin[],
  TKey extends OrionInferenceBucketKey,
  TAcc = {},
  TDepth extends readonly unknown[] = [],
> = TDepth["length"] extends typeof ORION_PLUGIN_SOFT_CAP
  ? TAcc
  : TPlugins extends readonly [infer THead, ...infer TRest]
    ? TRest extends readonly OrionPlugin[]
      ? THead extends OrionPlugin
        ? MergePluginBucket<
            TRest,
            TKey,
            MergeBucketEntry<TAcc, SafeObj<THead["$Infer"][TKey]>>,
            [...TDepth, unknown]
          >
        : MergePluginBucket<TRest, TKey, TAcc, [...TDepth, unknown]>
      : TAcc
    : TAcc;

/**
 * Fully merged inference payload for a tuple of server plugins — the phantom
 * type carried by {@link OrionConfig.$Infer}.
 */
export type InferOrionTypes<TPlugins extends readonly OrionPlugin[]> = {
  readonly api: MergePluginBucket<TPlugins, "api">;
  readonly catalog: MergePluginBucket<TPlugins, "catalog">;
  readonly client: MergePluginBucket<TPlugins, "client">;
  readonly mcp: MergePluginBucket<TPlugins, "mcp">;
  readonly schema: MergePluginBucket<TPlugins, "schema">;
};
