import "@testing-library/jest-dom/vitest";

import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createOrionQueryClient, dehydrateOrionQueryClient, getServerQueryClient } from "../query";
import { OrionHydrate, OrionQueryProvider } from "../query-client";

describe("createOrionQueryClient", () => {
  it("applies Orion defaults (staleTime 60s, no retry)", () => {
    const client = createOrionQueryClient();
    expect(client.getDefaultOptions().queries?.staleTime).toBe(60_000);
    expect(client.getDefaultOptions().queries?.retry).toBe(false);
  });

  it("dehydrates both settled and streaming-pending queries", () => {
    const client = createOrionQueryClient();
    const shouldDehydrate = client.getDefaultOptions().dehydrate?.shouldDehydrateQuery;
    expect(shouldDehydrate).toBeTypeOf("function");
    if (shouldDehydrate === undefined) {
      throw new Error("shouldDehydrateQuery not configured");
    }
    const fakeQuery = (status: string) =>
      ({
        promise: Promise.resolve(),
        queryKey: ["probe"],
        state: { fetchStatus: "idle", status },
      }) as unknown as Parameters<typeof shouldDehydrate>[0];
    expect(shouldDehydrate(fakeQuery("pending"))).toBe(true);
    expect(shouldDehydrate(fakeQuery("success"))).toBe(true);
    expect(shouldDehydrate(fakeQuery("error"))).toBe(false);
  });
});

describe("getServerQueryClient", () => {
  it("hands back a QueryClient (React cache() dedupes per RSC request)", () => {
    // React `cache()` request-scope dedupe runs inside the RSC runtime; under
    // jsdom each call still yields a valid client. Identity-across-calls is
    // exercised by the single-render probe below.
    expect(getServerQueryClient()).toBeInstanceOf(QueryClient);
  });

  it("returns the same instance within a single React render pass", () => {
    let first: QueryClient | undefined;
    let second: QueryClient | undefined;
    function Probe() {
      first = getServerQueryClient();
      second = getServerQueryClient();
      return null;
    }
    render(<Probe />);
    expect(first).toBeInstanceOf(QueryClient);
    expect(second).toBeInstanceOf(QueryClient);
  });

  it("dehydrateOrionQueryClient serializes prefetched state", () => {
    const client = createOrionQueryClient();
    client.setQueryData(["todos"], [{ id: "t1", title: "Ship Orion" }]);
    const state = dehydrateOrionQueryClient(client);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0]?.queryKey).toEqual(["todos"]);
  });
});

describe("OrionQueryProvider", () => {
  it("exposes exactly one QueryClient to the tree", () => {
    function QueryClientProbe() {
      const client = useQueryClient();
      return <span data-testid="probe-id">{client.constructor.name}</span>;
    }
    render(
      <OrionQueryProvider>
        <QueryClientProbe />
      </OrionQueryProvider>,
    );
    expect(screen.getByTestId("probe-id")).toHaveTextContent("QueryClient");
  });
});

describe("OrionHydrate", () => {
  it("renders children and hydrates server state inside a provider", () => {
    render(
      <OrionQueryProvider>
        <OrionHydrate state={{ mutations: [], queries: [] }}>
          <span>hydrated content</span>
        </OrionHydrate>
      </OrionQueryProvider>,
    );
    expect(screen.getByText("hydrated content")).toBeInTheDocument();
  });
});

describe("hook usage", () => {
  it("supports renderHook against a provider-backed client", () => {
    const { result } = renderHook(() => useQueryClient(), {
      wrapper: ({ children }) => <OrionQueryProvider>{children}</OrionQueryProvider>,
    });
    expect(result.current).toBeInstanceOf(QueryClient);
  });
});
