/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: `orion sync`.
 * Source of truth: src/features/<feature>/mcp.ts.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { OrionSessionDto } from "@orionstack/core";
import type { OrionToolDescriptor } from "@orionstack/next";

import { registerTodoTools } from "../../src/features/todos/mcp";

export const mcpToolDescriptors = [
  {
    name: "list_todos",
    description: "List the authenticated user's todos, optionally filtered by completion state.",
    inputSchemaJson: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        completed: {
          type: "boolean",
        },
      },
    },
  },
  {
    name: "create_todo",
    description: "Create a todo for the authenticated user with a non-empty title (max 280 chars).",
    inputSchemaJson: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        title: {
          type: "string",
          minLength: 1,
          maxLength: 280,
        },
      },
      required: ["title"],
    },
  },
  {
    name: "toggle_todo",
    description: "Toggle the completion state of one of the authenticated user's todos by id.",
    inputSchemaJson: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: {
          type: "string",
          minLength: 1,
        },
      },
      required: ["id"],
    },
  },
] as const satisfies readonly OrionToolDescriptor[];

/**
 * Registers every discovered feature's MCP tools for one verified
 * session. The host route calls this instead of importing features
 * directly, so `orion g feature` + `orion sync` add tools without any
 * hand-edited route code.
 */
export function registerGeneratedMcpTools(server: McpServer, session: OrionSessionDto): void {
  registerTodoTools(server, session);
}
