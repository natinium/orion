import { QueryClient, dehydrate, type DehydratedState } from "@tanstack/react-query";
import { cache } from "react";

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
