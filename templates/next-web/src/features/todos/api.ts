import { os } from "@orpc/server";
import { OrionError } from "@orionstack/core";
import type { OrionSessionDto } from "@orionstack/core";
import { authDal } from "@/lib/auth";
import * as dal from "./dal";
import {
  createTodoInputSchema,
  deleteTodoInputSchema,
  listTodosInputSchema,
  toggleTodoInputSchema,
} from "./schema";

/**
 * The shared oRPC context every Orion RPC surface receives. The RPC route
 * handler passes the raw request `Headers`; middleware derives the session.
 */
export interface OrionRpcContext {
  readonly headers: Headers;
}

/**
 * Orion error codes mapped onto oRPC error constructors. Custom codes keep
 * the exact `OrionErrorCode` wire identity (`AUTH_UNAUTHORIZED`, ...)
 * instead of degrading into generic `INTERNAL`.
 */
const orionErrorMap = {
  AUTH_FORBIDDEN: { status: 403 },
  AUTH_INFRA_ERROR: { status: 500 },
  AUTH_UNAUTHORIZED: { status: 401 },
} as const;

const orionContext = os.$context<OrionRpcContext>();

/**
 * Session middleware: infrastructure failures become typed 500s, missing
 * sessions become typed 401s — never `null` flowing into DALs.
 */
const requireUser = orionContext
  .errors(orionErrorMap)
  .use(async ({ context, errors, next }) => {
    const result = await authDal.getSession(context.headers);
    if (!result.ok) {
      // oRPC error constructors are callable factories — never `new` them.
      throw errors.AUTH_INFRA_ERROR({ data: { message: result.error.message } });
    }
    if (result.data === null) {
      throw errors.AUTH_UNAUTHORIZED({
        data: { message: "Authentication required: no active session." },
      });
    }
    return next({ context: { session: result.data } });
  });

type RequireUserContext = OrionRpcContext & { session: OrionSessionDto };

/** Converts DAL `OrionError`s into typed oRPC errors with preserved codes. */
function mapDalError(
  error: unknown,
  errors: {
    AUTH_FORBIDDEN: (options?: { data?: Record<string, unknown> }) => Error;
  },
): never {
  if (error instanceof OrionError && error.code === "AUTH_FORBIDDEN") {
    throw errors.AUTH_FORBIDDEN({
      data: {
        ...(error.details ?? {}),
        message: error.message,
      },
    });
  }
  throw error;
}

export const listTodos = requireUser
  .input(listTodosInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.listTodos((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });

export const createTodo = requireUser
  .input(createTodoInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.createTodo((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });

export const toggleTodo = requireUser
  .input(toggleTodoInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.toggleTodo((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });

export const deleteTodo = requireUser
  .input(deleteTodoInputSchema)
  .handler(async ({ context, errors, input }) => {
    try {
      return await dal.deleteTodo((context as RequireUserContext).session, input);
    } catch (error) {
      mapDalError(error, errors);
    }
  });
