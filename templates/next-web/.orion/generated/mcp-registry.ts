/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: `ORION_WRITE_MCP_ARTIFACTS=1 pnpm vitest run src/__tests__/artifacts`
 * Source of truth: src/features/todos/mcp.ts (zod schemas via z.toJSONSchema).
 */
import type { OrionToolDescriptor } from "@orionstack/next";

export const mcpToolDescriptors = [
  {
    name: "list_todos",
    description: "List the authenticated user's todos, optionally filtered by completion state.",
    inputSchemaJson: {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "properties": {
        "completed": {
          "type": "boolean"
        }
      }
    },
  },
  {
    name: "create_todo",
    description: "Create a todo for the authenticated user with a non-empty title (max 280 chars).",
    inputSchemaJson: {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "properties": {
        "title": {
          "type": "string",
          "minLength": 1,
          "maxLength": 280
        }
      },
      "required": [
        "title"
      ]
    },
  },
  {
    name: "toggle_todo",
    description: "Toggle the completion state of one of the authenticated user's todos by id.",
    inputSchemaJson: {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1
        }
      },
      "required": [
        "id"
      ]
    },
  },
] as const satisfies readonly OrionToolDescriptor[];
