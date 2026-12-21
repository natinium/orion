"use client";

import { CircleCheck, Circle, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useQueryState } from "nuqs";
import { useMemo } from "react";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  legacyCreateColumnHelper,
  useLegacyTable,
  type LegacyColumnDef,
} from "@tanstack/react-table/legacy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TodoCreateForm } from "./form";
import { orpc } from "./queries";
import { useTodosStore } from "./store";
import type { TodoDto } from "./schema";

const columnHelper = legacyCreateColumnHelper<TodoDto>();

// TanStack v9 legacy surface resolves the `columns` option against
// `ColumnDef<TFeatures, TData, unknown>`; per-column TValues (boolean/string)
// are intentionally carried as `any` here — the v8-compat docs pattern.
const columns: ReadonlyArray<LegacyColumnDef<TodoDto, any>> = [
  columnHelper.accessor("completed", {
    header: "Status",
    id: "completed",
  }),
  columnHelper.accessor("title", {
    header: "Title",
    id: "title",
  }),
  columnHelper.accessor("createdAt", {
    header: "Created",
    id: "createdAt",
  }),
];

/**
 * Client todos table: TanStack Table (v9 legacy surface) + nuqs search-param
 * filtering + optimistic toggle overlays backed by the per-request Zustand
 * store. Data arrives hydrated from the RSC prefetch — no refetch on mount.
 */
export function TodosTable() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useQueryState("q", { defaultValue: "" });
  const listQuery = useQuery(orpc.todos.list.queryOptions({ input: {} }));
  const toggleMutation = useMutation(
    orpc.todos.toggle.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.todos.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );
  const deleteMutation = useMutation(
    orpc.todos.delete.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.todos.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );

  const optimisticCompleted = useTodosStore((state) => state.optimisticCompleted);
  const pendingToggles = useTodosStore((state) => state.pendingToggles);
  const markOptimistic = useTodosStore((state) => state.markOptimistic);
  const unmarkOptimistic = useTodosStore((state) => state.unmarkOptimistic);
  const markPending = useTodosStore((state) => state.markPending);
  const unmarkPending = useTodosStore((state) => state.unmarkPending);

  const todos = useMemo<TodoDto[]>(
    () =>
      (listQuery.data ?? []).map((todo) => {
        const optimistic = optimisticCompleted[todo.id];
        return optimistic === undefined ? todo : { ...todo, completed: optimistic };
      }),
    [listQuery.data, optimisticCompleted],
  );

  const table = useLegacyTable({
    columns,
    data: todos,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    globalFilterFn: "includesString",
    state: { globalFilter: filter },
    onGlobalFilterChange: setFilter,
  });

  function onToggle(todo: TodoDto): void {
    markOptimistic(todo.id, !todo.completed);
    markPending(todo.id);
    toggleMutation.mutate(
      { id: todo.id },
      {
        onSettled: () => {
          unmarkOptimistic(todo.id);
          unmarkPending(todo.id);
        },
      },
    );
  }

  if (listQuery.isPending) {
    return <p className="text-sm text-neutral-500">Loading todos…</p>;
  }

  if (listQuery.isError) {
    return (
      <p className="text-sm text-red-600" role="alert">
        Failed to load todos: {String(listQuery.error.message)}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        aria-label="Filter todos by title"
        onChange={(event) => {
          void setFilter(event.target.value);
        }}
        placeholder="Filter todos…"
        value={filter}
      />
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-neutral-200 text-xs tracking-wide text-neutral-500 uppercase">
            {table.getHeaderGroups()[0]?.headers.map((header) => (
              <th className="px-3 py-2 font-medium" key={header.column.id}>
                {String(header.column.columnDef.header ?? header.column.id)}
              </th>
            ))}
            <th className="px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => {
            const todo = row.original;
            const pending = pendingToggles.includes(todo.id);
            return (
              <tr className="border-b border-neutral-100 hover:bg-neutral-50" key={row.id}>
                <td className="px-3 py-2">
                  <button
                    aria-disabled={pending}
                    aria-label={
                      todo.completed ? `Mark ${todo.title} as open` : `Mark ${todo.title} as done`
                    }
                    className="inline-flex"
                    onClick={() => onToggle(todo)}
                    type="button"
                  >
                    {todo.completed ? (
                      <CircleCheck aria-hidden className="size-5 text-emerald-600" />
                    ) : (
                      <Circle aria-hidden className="size-5 text-neutral-400" />
                    )}
                  </button>
                </td>
                <td className="px-3 py-2 text-neutral-900">
                  <span className={todo.completed ? "line-through text-neutral-400" : ""}>
                    {row.getValue<string>("title")}
                  </span>
                </td>
                <td className="px-3 py-2 text-neutral-500">
                  {new Date(row.getValue<string>("createdAt")).toLocaleString("en-US")}
                </td>
                <td className="px-3 py-2 text-right">
                  <Button
                    aria-label={`Delete ${todo.title}`}
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate({ id: todo.id })}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </td>
              </tr>
            );
          })}
          {table.getRowModel().rows.length === 0 ? (
            <tr>
              <td className="px-3 py-6 text-center text-neutral-400" colSpan={4}>
                No todos yet — create the first one below.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <TodoCreateForm />
    </div>
  );
}
