import { z } from "zod";
import { computeToolDescriptorHash, type OrionToolDescriptor } from "@orionstack/next";
import type { McpServer } from "@modelcontextprotocol/server";
import type { OrionSessionDto } from "@orionstack/core";
import * as dal from "./dal";
import {
  createTodoInputSchema,
  listTodosInputSchema,
  toggleTodoInputSchema,
} from "./schema";

/**
 * MCP tool surface for the todos feature (spec `2025-11-25`).
 *
 * `z.toJSONSchema` is the ONLY producer of descriptor JSON — the same zod
 * schemas validate RPC inputs, form submissions and MCP calls, so the
 * descriptors in `.orion/generated/mcp-registry.ts` and the lock digests in
 * `.orion/mcp-lock.json` stay reproducible across machines.
 */

const listTodosInputJson = z.toJSONSchema(listTodosInputSchema, { io: "input" });
const createTodoInputJson = z.toJSONSchema(createTodoInputSchema, { io: "input" });
const toggleTodoInputJson = z.toJSONSchema(toggleTodoInputSchema, { io: "input" });

export const todoToolDescriptors = [
  {
    description: "List the authenticated user's todos, optionally filtered by completion state.",
    inputSchemaJson: listTodosInputJson,
    name: "list_todos",
  },
  {
    description: "Create a todo for the authenticated user with a non-empty title (max 280 chars).",
    inputSchemaJson: createTodoInputJson,
    name: "create_todo",
  },
  {
    description: "Toggle the completion state of one of the authenticated user's todos by id.",
    inputSchemaJson: toggleTodoInputJson,
    name: "toggle_todo",
  },
] as const satisfies readonly OrionToolDescriptor[];

export type TodoToolName = (typeof todoToolDescriptors)[number]["name"];

/** Convenience for the lockfile generator script and integrity tests. */
export function computeTodoToolLockfile(): Record<string, string> {
  return Object.fromEntries(
    todoToolDescriptors.map((tool) => [tool.name, computeToolDescriptorHash(tool)]),
  );
}

function textResult(payload: unknown) {
  return {
    content: [{ text: JSON.stringify(payload), type: "text" as const }],
  };
}

/**
 * Registers the todos tools on an MCP server instance for one verified
 * session. The handler factory runs per request (stateless streamable
 * HTTP), so the session closure is always the current bearer token's.
 */
export function registerTodoTools(server: McpServer, session: OrionSessionDto): void {
  server.registerTool(
    "list_todos",
    {
      description: todoToolDescriptors[0].description,
      inputSchema: listTodosInputSchema,
      title: "List Todos",
    },
    async (input) => textResult(await dal.listTodos(session, input)),
  );

  server.registerTool(
    "create_todo",
    {
      description: todoToolDescriptors[1].description,
      inputSchema: createTodoInputSchema,
      title: "Create Todo",
    },
    async (input) => textResult(await dal.createTodo(session, input)),
  );

  server.registerTool(
    "toggle_todo",
    {
      description: todoToolDescriptors[2].description,
      inputSchema: toggleTodoInputSchema,
      title: "Toggle Todo",
    },
    async (input) => textResult(await dal.toggleTodo(session, input)),
  );
}
