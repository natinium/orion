"use client";

import { createORPCReactQueryUtils, type RouterUtils } from "@orpc/react-query";
import type { RouterClient } from "@orpc/server";
import { client } from "@/lib/rpc/client";
import type { OrionRouter } from "@/lib/rpc/router";

/**
 * TanStack Query utilities over the typed oRPC client. Client components use
 * `orpc.todos.list.queryOptions({ input })` etc. For invalidations, derive
 * keys from `queryOptions(...).queryKey` so RSC prefetches (built with the
 * same `buildKey` shape) hydrate without refetching.
 *
 * The explicit `RouterUtils<...>` annotation keeps the exported declaration
 * portable (TS2883): oRPC's deep inference otherwise leaks a private
 * `ErrorFromErrorMap` path from the pnpm store into emitted `.d.ts` files.
 */
export const orpc: RouterUtils<RouterClient<OrionRouter>> =
  createORPCReactQueryUtils<RouterClient<OrionRouter>>(client);
