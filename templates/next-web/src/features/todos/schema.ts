import { z } from "zod";

/**
 * The single source of truth for todo validation. The same zod schemas power
 * the oRPC input validation, the TanStack Form validators, the MCP tool
 * JSON-Schema descriptors (via `z.toJSONSchema`) and the adversarial
 * Flight-payload unit suite.
 */

export const todoTitleSchema = z
  .string()
  .trim()
  .min(1, "Title is required")
  .max(280, "Title must be 280 characters or fewer");

export const createTodoInputSchema = z.object({
  title: todoTitleSchema,
});
export type CreateTodoInput = z.infer<typeof createTodoInputSchema>;

export const listTodosInputSchema = z.object({
  completed: z.boolean().optional(),
});
export type ListTodosInput = z.infer<typeof listTodosInputSchema>;

export const toggleTodoInputSchema = z.object({
  id: z.string().min(1),
});
export type ToggleTodoInput = z.infer<typeof toggleTodoInputSchema>;

export const deleteTodoInputSchema = z.object({
  id: z.string().min(1),
});
export type DeleteTodoInput = z.infer<typeof deleteTodoInputSchema>;

/** Wire-stable todo projection returned by every surface (RPC, MCP, RSC). */
export interface TodoDto {
  readonly completed: boolean;
  /** ISO-8601 timestamp. */
  readonly createdAt: string;
  readonly id: string;
  readonly title: string;
  /** ISO-8601 timestamp. */
  readonly updatedAt: string;
}
