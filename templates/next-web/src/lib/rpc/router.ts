import * as todosProcedures from "@/features/todos/api";

/**
 * The oRPC router for the reference template. Procedure implementations live
 * next to their feature (see `src/features/todos/api.ts`); this object is
 * the single wire contract consumed by the RPC handler, the OpenAPI
 * generator, and the typed client.
 */
export const router = {
  todos: {
    create: todosProcedures.createTodo,
    delete: todosProcedures.deleteTodo,
    list: todosProcedures.listTodos,
    toggle: todosProcedures.toggleTodo,
  },
};

export type OrionRouter = typeof router;
