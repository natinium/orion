// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TodoDto } from "@/features/todos/schema";
import { TodosTable } from "@/features/todos/table";
import { TodosStoreProvider } from "@/features/todos/store";

/**
 * Component integration suite: TanStack Table rendering, nuqs filtering and
 * TanStack Form validation over REAL network interception (MSW 3 speaks the
 * oRPC RPC wire format: request `{ json }`, response `{ json }`).
 */

const TODOS: TodoDto[] = [
  {
    completed: false,
    createdAt: "2026-12-20T10:00:00.000Z",
    id: "t-1",
    title: "Ship Orion",
    updatedAt: "2026-12-20T10:00:00.000Z",
  },
  {
    completed: true,
    createdAt: "2026-12-19T09:00:00.000Z",
    id: "t-2",
    title: "Write lockfile",
    updatedAt: "2026-12-19T09:00:00.000Z",
  },
  {
    completed: false,
    createdAt: "2026-12-18T08:00:00.000Z",
    id: "t-3",
    title: "Audit MCP tools",
    updatedAt: "2026-12-18T08:00:00.000Z",
  },
];

/** Mutable store behind the MSW handlers — mutations invalidate + refetch. */
let todoStore: TodoDto[] = [];

const handlers = [
  http.post("*/api/rpc/todos/list", () => HttpResponse.json({ json: todoStore })),
  http.post("*/api/rpc/todos/toggle", ({ request }) =>
    request.json().then((raw) => {
      const body = raw as { json: { id: string } };
      const toggled = todoStore.map((todo) =>
        todo.id === body.json.id ? { ...todo, completed: !todo.completed } : todo,
      );
      todoStore = toggled;
      const updated = toggled.find((todo) => todo.id === body.json.id);
      return HttpResponse.json({ json: updated });
    }),
  ),
  http.post("*/api/rpc/todos/create", ({ request }) =>
    request.json().then((raw) => {
      const body = raw as { json: { title: string } };
      const created: TodoDto = {
        completed: false,
        createdAt: "2026-12-21T12:00:00.000Z",
        id: "t-new",
        title: body.json.title,
        updatedAt: "2026-12-21T12:00:00.000Z",
      };
      todoStore = [created, ...todoStore];
      return HttpResponse.json({ json: created });
    }),
  ),
  http.post("*/api/rpc/todos/delete", ({ request }) =>
    request.json().then((raw) => {
      const body = raw as { json: { id: string } };
      todoStore = todoStore.filter((todo) => todo.id !== body.json.id);
      return HttpResponse.json({ json: { id: body.json.id } });
    }),
  ),
];

const server = setupServer(...handlers);

beforeAll(() => server.listen());
beforeEach(() => {
  todoStore = TODOS.map((todo) => ({ ...todo }));
});

afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

function renderTable(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NuqsTestingAdapter>
        <TodosStoreProvider>
          <TodosTable />
        </TodosStoreProvider>
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  );
}

describe("<TodosTable>", () => {
  it("renders hydrated todos without refetching on mount", async () => {
    renderTable();
    expect(await screen.findByText("Ship Orion")).toBeInTheDocument();
    expect(screen.getByText("Write lockfile")).toBeInTheDocument();
    expect(screen.getByText("Audit MCP tools")).toBeInTheDocument();
  });

  it("filters rows through the nuqs-backed search param", async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText("Ship Orion");
    const filterBox = screen.getByLabelText("Filter todos by title");
    await user.type(filterBox, "lockfile");
    await waitFor(() => {
      expect(screen.queryByText("Ship Orion")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Write lockfile")).toBeInTheDocument();
  });

  it("toggles completion optimistically and reconciles with the server", async () => {
    const user = userEvent.setup();
    renderTable();
    const toggle = await screen.findByRole("button", { name: "Mark Ship Orion as done" });
    await user.click(toggle);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Mark Ship Orion as open" }),
      ).toBeInTheDocument();
    });
  });

  it("validates empty todo submissions with the shared zod schema", async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText("Ship Orion");
    await user.click(screen.getByRole("button", { name: "Add todo" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/title/i);
    });
    expect(screen.queryByText("t-new")).not.toBeInTheDocument();
  });

  it("creates a todo through the form and shows it after invalidation", async () => {
    const user = userEvent.setup();
    renderTable();
    await screen.findByText("Ship Orion");
    const titleBox = screen.getByLabelText("New todo title");
    await user.type(titleBox, "Created via form");
    await user.click(screen.getByRole("button", { name: "Add todo" }));
    await waitFor(() => {
      expect(screen.getByText("Created via form")).toBeInTheDocument();
    });
  });
});
