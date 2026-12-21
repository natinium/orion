"use client";

/**
 * Client components for `@orionstack/next`.
 *
 * This module carries the `"use client"` directive on the same file that
 * defines the components, so the React client boundary holds even when a
 * bundler tree-shakes straight through the `@orionstack/next/client`
 * re-export entry (`sideEffects: false` must never collapse it).
 */
import {
  HydrationBoundary,
  QueryClientProvider,
  type DehydratedState,
} from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { createOrionQueryClient } from "./query";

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
