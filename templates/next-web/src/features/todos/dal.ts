import "server-only";

import { randomUUID } from "node:crypto";

import { and, desc, eq } from "drizzle-orm";
import { OrionError, type OrionSessionDto } from "@orionstack/core";
import { db } from "@/db";
import { todos, type TodoRow } from "@/db/schema";
import type {
  CreateTodoInput,
  DeleteTodoInput,
  ListTodosInput,
  TodoDto,
  ToggleTodoInput,
} from "./schema";

/**
 * Todos DAL — the ONLY module allowed to query the todos table.
 *
 * Security invariants (enforced by `dal.security.test.ts`):
 * 1. Every read/write is scoped by the verified session's `userId`.
 * 2. A row that exists but belongs to another user is indistinguishable
 *    from a missing row (`AUTH_FORBIDDEN` + `reason: forbidden_or_not_found`)
 *    — no existence oracle for other tenants.
 * 3. Infrastructure failures propagate; nothing here converts a DB error
 *    into an empty list or a `null`.
 */

function toDto(row: TodoRow): TodoDto {
  return {
    completed: row.completed,
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function forbiddenOrNotFound(todoId: string): OrionError {
  return new OrionError(
    `Todo "${todoId}" does not exist for this session (or belongs to another user).`,
    {
      code: "AUTH_FORBIDDEN",
      details: { reason: "forbidden_or_not_found", todoId },
    },
  );
}

export async function listTodos(
  session: OrionSessionDto,
  input: ListTodosInput,
): Promise<TodoDto[]> {
  const scope = eq(todos.userId, session.user.id);
  const rows = await db
    .select()
    .from(todos)
    .where(input.completed === undefined ? scope : and(scope, eq(todos.completed, input.completed)))
    .orderBy(desc(todos.createdAt));
  return rows.map(toDto);
}

export async function createTodo(
  session: OrionSessionDto,
  input: CreateTodoInput,
): Promise<TodoDto> {
  const now = new Date();
  const rows = await db
    .insert(todos)
    .values({
      completed: false,
      createdAt: now,
      id: randomUUID(),
      title: input.title,
      updatedAt: now,
      userId: session.user.id,
    })
    .returning();
  const row = rows[0];
  if (!row) {
    throw new Error("todo insert returned no row — infrastructure invariant violated");
  }
  return toDto(row);
}

export async function toggleTodo(
  session: OrionSessionDto,
  input: ToggleTodoInput,
): Promise<TodoDto> {
  const scope = and(eq(todos.id, input.id), eq(todos.userId, session.user.id));
  const existingRows = await db.select().from(todos).where(scope);
  const existing = existingRows[0];
  if (!existing) {
    throw forbiddenOrNotFound(input.id);
  }
  const updatedRows = await db
    .update(todos)
    .set({ completed: !existing.completed, updatedAt: new Date() })
    .where(scope)
    .returning();
  const updated = updatedRows[0];
  if (!updated) {
    throw new Error("todo update returned no row — infrastructure invariant violated");
  }
  return toDto(updated);
}

export async function deleteTodo(
  session: OrionSessionDto,
  input: DeleteTodoInput,
): Promise<{ id: string }> {
  const scope = and(eq(todos.id, input.id), eq(todos.userId, session.user.id));
  const existingRows = await db.select().from(todos).where(scope);
  const existing = existingRows[0];
  if (!existing) {
    throw forbiddenOrNotFound(input.id);
  }
  await db.delete(todos).where(scope);
  return { id: input.id };
}
