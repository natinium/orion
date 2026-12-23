import type { MergePluginBucket, OrionPluginInference } from "./infer";

/** A declared environment variable consumed by a plugin. */
export interface OrionEnvSpec {
  readonly description?: string;
  readonly name: string;
  readonly required: boolean;
}

/** Context handed to plugin sync hooks by the compiler. */
export interface OrionPluginSyncContext {
  readonly log: (message: string) => void;
  readonly manifestPath: string;
}

/** Sync hook invoked by `orion sync` for each contributing plugin. */
export type OrionPluginSyncHook = (context: OrionPluginSyncContext) => void | Promise<void>;

/** Author-facing plugin definition accepted by {@link defineOrionPlugin}. */
export interface OrionPluginDefinition<
  TId extends string = string,
  TSchema = {},
  TApi = {},
  TMcp = {},
  TCatalog = {},
  TClient = {},
> {
  readonly api?: TApi;
  readonly catalog?: TCatalog;
  readonly client?: TClient;
  readonly env?: readonly OrionEnvSpec[];
  readonly id: TId;
  readonly mcp?: TMcp;
  readonly onSync?: OrionPluginSyncHook;
  readonly schema?: TSchema;
  readonly version: string;
}

/**
 * A compiled Orion server plugin.
 *
 * `$Infer` is a phantom: authors never provide it, and the runtime value is
 * `undefined` — the entire payload lives in the type system, so plugin
 * objects stay zero-cost on the wire and in bundles.
 */
export interface OrionPlugin<
  TId extends string = string,
  TInf extends OrionPluginInference = OrionPluginInference,
> {
  /** Phantom inference payload (always `undefined` at runtime). */
  readonly $Infer: TInf;
  readonly api?: TInf["api"];
  readonly catalog?: TInf["catalog"];
  readonly client?: TInf["client"];
  readonly env?: readonly OrionEnvSpec[];
  readonly id: TId;
  readonly mcp?: TInf["mcp"];
  readonly onSync?: OrionPluginSyncHook;
  readonly schema?: TInf["schema"];
  readonly version: string;
}

/**
 * Declares an Orion server plugin with fully inferred `$Infer` buckets.
 * Plugin authors never write manual type boilerplate — each hook's literal
 * shape flows straight into the phantom payload.
 */
export function defineOrionPlugin<
  TId extends string,
  TSchema extends object = {},
  TApi extends object = {},
  TMcp extends object = {},
  TCatalog extends object = {},
  TClient extends object = {},
>(
  definition: OrionPluginDefinition<TId, TSchema, TApi, TMcp, TCatalog, TClient>,
): OrionPlugin<TId, OrionPluginInference<TSchema, TApi, TMcp, TCatalog, TClient>> {
  return {
    $Infer: undefined as unknown as OrionPluginInference<TSchema, TApi, TMcp, TCatalog, TClient>,
    api: definition.api,
    catalog: definition.catalog,
    client: definition.client,
    env: definition.env,
    id: definition.id,
    mcp: definition.mcp,
    onSync: definition.onSync,
    schema: definition.schema,
    version: definition.version,
  };
}

/** Author-facing client plugin definition accepted by {@link defineOrionClientPlugin}. */
export interface OrionClientPluginDefinition<TServer extends OrionPlugin = OrionPlugin> {
  /** Phantom link to the paired server plugin (stripped at runtime). */
  readonly $InferServerPlugin?: TServer;
  readonly id: string;
  readonly version: string;
}

/**
 * A browser-side plugin phantom-linked to its paired server plugin. The
 * client-facing action types are derived from the server plugin's `client`
 * bucket, so both sides can never drift apart.
 */
export interface OrionClientPlugin<TServer extends OrionPlugin = OrionPlugin> {
  /** Phantom link to the paired server plugin (always `undefined` at runtime). */
  readonly $InferServerPlugin?: TServer;
  readonly id: string;
  readonly version: string;
}

/** Declares an Orion client plugin paired with a server plugin. */
export function defineOrionClientPlugin<TServer extends OrionPlugin>(
  definition: OrionClientPluginDefinition<TServer>,
): OrionClientPlugin<TServer> {
  return {
    $InferServerPlugin: undefined as unknown as TServer,
    id: definition.id,
    version: definition.version,
  };
}

/**
 * Projects the paired server-plugin tuple out of a client-plugin tuple by
 * following each phantom `$InferServerPlugin` link. Mapping over the tuple
 * preserves positional tuple structure (no widening to `OrionPlugin[]`).
 */
type ServersOf<TClientPlugins extends readonly OrionClientPlugin[]> = {
  [TIndex in keyof TClientPlugins]: NonNullable<TClientPlugins[TIndex]["$InferServerPlugin"]>;
};

/**
 * Merged client-facing actions for a tuple of client plugins. Because the
 * input is a preserved tuple (via the `const` type parameter on
 * {@link createOrionClient}), each action keeps its exact method signature —
 * never collapsing under union or array inference.
 */
export type ClientActionsOf<TClientPlugins extends readonly OrionClientPlugin[]> =
  MergePluginBucket<ServersOf<TClientPlugins>, "client">;

/** A fully typed Orion client instance. */
export interface OrionClient<
  TClientPlugins extends readonly OrionClientPlugin[] = readonly OrionClientPlugin[],
> {
  readonly $Infer: { readonly client: ClientActionsOf<TClientPlugins> };
  readonly actions: ClientActionsOf<TClientPlugins>;
  readonly plugins: TClientPlugins;
}

/**
 * Instantiates a typed Orion client. The `const` type parameter keeps the
 * client plugin array a precise tuple so client action methods keep their
 * exact signatures across all paired plugins.
 */
export function createOrionClient<const TClientPlugins extends readonly OrionClientPlugin[]>(
  clientPlugins: TClientPlugins,
): OrionClient<TClientPlugins> {
  return {
    $Infer: {
      client: undefined as unknown as ClientActionsOf<TClientPlugins>,
    },
    actions: undefined as unknown as ClientActionsOf<TClientPlugins>,
    plugins: clientPlugins,
  };
}
