"use client";

import { createORPCReactQueryUtils } from "@orpc/react-query";
import type { RouterClient } from "@orpc/server";
import { client } from "@/lib/rpc/client";
import type { OrionRouter } from "@/lib/rpc/router";

/**
 * TanStack Query utilities over the typed oRPC client. Client components use
 * `orpc.todos.list.queryOptions({ input })` etc. For invalidations, derive
 * keys from `queryOptions(...).queryKey` so RSC prefetches (built with the
 * same `buildKey` shape) hydrate without refetching.
 */
export const orpc = createORPCReactQueryUtils<RouterClient<OrionRouter>>(client);
