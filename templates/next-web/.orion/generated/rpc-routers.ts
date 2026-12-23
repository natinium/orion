/**
 * GENERATED FILE — do not edit by hand.
 * Regenerate with: `orion sync`.
 * Wire contract: consume via `import { generatedFeatureRouters }` in the
 * user router (src/lib/rpc/router.ts); verb keys follow the CRUD convention.
 */

import * as todosApi from "@/features/todos/api";

export const generatedFeatureRouters = {
  todos: {
    create: todosApi.createTodo,
    delete: todosApi.deleteTodo,
    list: todosApi.listTodos,
    toggle: todosApi.toggleTodo,
  },
};
