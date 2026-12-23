"use client";

import { createContext, createElement, useContext, useRef, type ReactNode } from "react";
import { createStore, useStore } from "zustand";

/**
 * Zustand v5 store-per-request pattern: the store is created once per React
 * tree (not per module), so SSR renders never share UI state across
 * requests and each hydration gets fresh optimistic overlays.
 */

export interface TodosUiState {
  /** Overlay of optimistic completion flips keyed by todo id. */
  readonly optimisticCompleted: Readonly<Record<string, boolean>>;
  /** Ids with an in-flight mutation (spinner on the row toggle). */
  readonly pendingToggles: readonly string[];
  /** Arrow-property signatures (not methods) — safe to select via zustand. */
  markOptimistic: (id: string, completed: boolean) => void;
  markPending: (id: string) => void;
  reset: () => void;
  unmarkOptimistic: (id: string) => void;
  unmarkPending: (id: string) => void;
}

export type TodosStoreApi = ReturnType<typeof createTodosStore>;

/** Module-private factory; the provider below is the only consumer. */
function createTodosStore() {
  return createStore<TodosUiState>((set) => ({
    markOptimistic: (id, completed) =>
      set((state) => ({ optimisticCompleted: { ...state.optimisticCompleted, [id]: completed } })),
    markPending: (id) =>
      set((state) => ({
        pendingToggles: state.pendingToggles.includes(id)
          ? state.pendingToggles
          : [...state.pendingToggles, id],
      })),
    optimisticCompleted: {},
    pendingToggles: [],
    reset: () => set({ optimisticCompleted: {}, pendingToggles: [] }),
    unmarkOptimistic: (id) =>
      set((state) => {
        const next = { ...state.optimisticCompleted };
        delete next[id];
        return { optimisticCompleted: next };
      }),
    unmarkPending: (id) =>
      set((state) => ({ pendingToggles: state.pendingToggles.filter((p) => p !== id) })),
  }));
}

const TodosStoreContext = createContext<TodosStoreApi | null>(null);

export function TodosStoreProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<TodosStoreApi | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createTodosStore();
  }
  return createElement(TodosStoreContext.Provider, { children, value: storeRef.current });
}

export function useTodosStore<T>(selector: (state: TodosUiState) => T): T {
  const store = useContext(TodosStoreContext);
  if (store === null) {
    throw new Error("useTodosStore must be used inside <TodosStoreProvider>");
  }
  return useStore(store, selector);
}
