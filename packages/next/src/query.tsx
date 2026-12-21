import {
  HydrationBoundary,
  QueryClient,
  QueryClientProvider,
  dehydrate,
  type DehydratedState,
} from "@tanstack/react-query";
import { cache, useState, type ReactNode } from "react";

/**
 * Request-isolated query client for SSR prefetching.
 *
 * Call this inside server components: React `cache()` guarantees one client
 * per request, so prefetches and the final `dehydrate()` share state without
 * leaking across concurrent renders.
 */
export const getServerQueryClient = cache(createOrionQueryClient);

/**
 * Creates the opinionated Orion `QueryClient`.
 *
 * - `staleTime: 60s` keeps RSC prefetches useful after hydration.
 * - `shouldDehydrateQuery` also streams *pending* queries, so SSR suspense
 *   boundaries hydrate progressively instead of dropping in-flight fetches.
 */
export function createOrionQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 60_000,
      },
      dehydrate: {
        shouldDehydrateQuery: (query) =>
          query.state.status === "success" || query.state.status === "pending",
      },
    },
  });
}

/** Server-side helper: dehydrates a fully-settled or streamed query client. */
export function dehydrateOrionQueryClient(client: QueryClient): DehydratedState {
  return dehydrate(client);
}

/** Props for {@link OrionQueryProvider}. */
export interface OrionQueryProviderProps {
  readonly children: ReactNode;
}

/**
 * Client-side query provider for Orion-generated apps. Creates exactly one
 * client per React tree (per browser session), never per render.
 */
export function OrionQueryProvider({ children }: OrionQueryProviderProps) {
  const [queryClient] = useState(createOrionQueryClient);
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** Props for {@link OrionHydrate}. */
export interface OrionHydrateProps {
  readonly children: ReactNode;
  /** Serialized server state produced by `dehydrate(getServerQueryClient())`. */
  readonly state: DehydratedState;
}

/**
 * Wraps TanStack Query's `HydrationBoundary` so server-prefetched queries
 * hydrate into the client tree without refetching on mount.
 */
export function OrionHydrate({ children, state }: OrionHydrateProps) {
  return <HydrationBoundary state={state}>{children}</HydrationBoundary>;
}
