"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "@tanstack/react-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { orpc } from "./queries";
import { createTodoInputSchema } from "./schema";

/**
 * TanStack Form v1 with the shared zod schema as the submit validator
 * (Standard Schema — no adapter package needed). Submitting calls the oRPC
 * mutation and invalidates the hydrated list query.
 */
export function TodoCreateForm() {
  const queryClient = useQueryClient();
  const createMutation = useMutation(
    orpc.todos.create.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: orpc.todos.list.queryOptions({ input: {} }).queryKey,
        });
      },
    }),
  );

  const form = useForm({
    defaultValues: { title: "" },
    onSubmit: async ({ value, formApi }) => {
      await createMutation.mutateAsync({ title: value.title });
      formApi.reset();
    },
    validators: { onSubmit: createTodoInputSchema },
  });

  return (
    <form
      className="flex items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <form.Field name="title">
        {(field) => (
          <div className="flex-1">
            <Input
              aria-label="New todo title"
              id="todo-title"
              name={field.name}
              onBlur={field.handleBlur}
              onChange={(event) => field.setValue(event.target.value)}
              placeholder="What needs doing?"
              value={field.state.value}
            />
            {field.state.meta.errors.length > 0 ? (
              <p className="mt-1 text-xs text-red-600" role="alert">
                {field.state.meta.errors
                  .map((error) => {
                    if (typeof error === "string") {
                      return error;
                    }
                    const message = (error as { message?: string }).message;
                    if (typeof message === "string") {
                      return message;
                    }
                    if (typeof error === "object" && error !== null && !Array.isArray(error)) {
                      return JSON.stringify(error);
                    }
                    return String(error);
                  })
                  .join(", ")}
              </p>
            ) : null}
          </div>
        )}
      </form.Field>
      <Button disabled={createMutation.isPending} type="submit">
        {createMutation.isPending ? "Adding…" : "Add todo"}
      </Button>
    </form>
  );
}
