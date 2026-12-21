import { dehydrateOrionQueryClient, getServerQueryClient } from "@orionstack/next";
import { OrionHydrate } from "@orionstack/next/client";
import { buildKey } from "@orpc/react-query";
import { call } from "@orpc/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { authDal } from "@/lib/auth";
import { listTodos } from "@/features/todos/api";
import { TodosTable } from "@/features/todos/table";
import { TodosStoreProvider } from "@/features/todos/store";
import type { TodoDto } from "@/features/todos/schema";

/**
 * Protected todos surface.
 *
 * With `cacheComponents`, the page shell prerenders statically; everything
 * touching cookies/DB lives inside `<Suspense>` and streams per request.
 * The list query is prefetched server-side through the SAME oRPC procedure
 * the RPC route serves, under the SAME operation key the client uses — so
 * `<OrionHydrate>` transfers it and the table never refetches on mount.
 */
function TodosSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite" className="text-sm text-neutral-500">
      Loading your todos…
    </div>
  );
}

async function TodosContent() {
  const requestHeaders = await headers();
  const sessionResult = await authDal.getSession(requestHeaders);
  if (!sessionResult.ok) {
    // Infrastructure failure — render an explicit 500 boundary, never a
    // fake "signed out" state.
    throw new Error(`Session lookup failed: ${sessionResult.error.message}`);
  }
  if (sessionResult.data === null) {
    redirect("/login");
  }

  const queryClient = getServerQueryClient();
  const listKey = buildKey(["todos", "list"], { type: "query", input: {} });
  await queryClient.prefetchQuery({
    queryKey: listKey,
    queryFn: async () =>
      call(listTodos, {}, { context: { headers: requestHeaders } }) as Promise<TodoDto[]>,
  });
  const dehydrated = dehydrateOrionQueryClient(queryClient);

  return (
    <TodosStoreProvider>
      <OrionHydrate state={dehydrated}>
        <TodosTable />
      </OrionHydrate>
    </TodosStoreProvider>
  );
}

export default function TodosPage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Todos</h1>
        <p className="text-sm text-neutral-500">
          Tenant-scoped CRUD with optimistic toggles, oRPC contracts, and
          SSR hydration.
        </p>
      </div>
      <Suspense fallback={<TodosSkeleton />}>
        <TodosContent />
      </Suspense>
    </div>
  );
}
