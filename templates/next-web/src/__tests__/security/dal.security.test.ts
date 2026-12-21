import { createProcedureClient, ORPCError, type AnyProcedure } from "@orpc/server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureSchema, wipeSchema } from "@/db/bootstrap";
import { db } from "@/db";
import { todos as todosTable } from "@/db/schema";
import { createTodo, listTodos, toggleTodo, type OrionRpcContext } from "@/features/todos/api";
import * as dal from "@/features/todos/dal";
import { auth, authDal } from "@/lib/auth";

/**
 * DAL + RPC security contract suite.
 *
 * Sessions are seeded through the REAL Better Auth sign-up flow (signed
 * cookies), then the four Orion invariants are asserted through the same
 * procedure clients the wire serves:
 * 1. Unauthenticated calls → typed `AUTH_UNAUTHORIZED`, never data.
 * 2. Cross-tenant IDOR → `AUTH_FORBIDDEN` with `forbidden_or_not_found`,
 *    and the foreign row stays intact.
 * 3. Two concurrent sessions never see each other's DTOs.
 * 4. Infrastructure failures stay `AUTH_INFRA_ERROR` — never converted
 *    into "no data" or a fake 401.
 */

const PASSWORD = "orion-password-a-123";

type AnyOrpcError = InstanceType<typeof ORPCError>;

function signedCookieFrom(headers: Headers): string {
  const prefix = "better-auth.session_token=";
  const setCookie = headers.getSetCookie().find((cookie) => cookie.startsWith(prefix));
  if (!setCookie) {
    throw new Error("signUpEmail did not return a session cookie");
  }
  const pair = setCookie.split(";")[0] ?? "";
  const value = pair.slice(prefix.length);
  if (value.length === 0) {
    throw new Error("session cookie has an empty value");
  }
  return value;
}

function headersFor(cookieValue: string): Headers {
  return new Headers({ cookie: `better-auth.session_token=${cookieValue}` });
}

/** Context-bridging procedure client: the caller supplies `{ headers }`. */
function procedureClient(procedure: AnyProcedure) {
  return createProcedureClient(procedure, {
    context: (callerContext: unknown) => callerContext as OrionRpcContext,
  });
}

const listClient = procedureClient(listTodos);
const toggleClient = procedureClient(toggleTodo);
const createClient = procedureClient(createTodo);

let cookieA = "";
let cookieB = "";

beforeAll(async () => {
  await wipeSchema(db);
  await ensureSchema(db);
  const a = await auth.api.signUpEmail({
    body: { email: "user-a@orion.dev", name: "User A", password: PASSWORD },
    returnHeaders: true,
  });
  cookieA = signedCookieFrom(a.headers);
  const b = await auth.api.signUpEmail({
    body: { email: "user-b@orion.dev", name: "User B", password: PASSWORD },
    returnHeaders: true,
  });
  cookieB = signedCookieFrom(b.headers);
  await createClient({ title: "A's todo" }, { context: { headers: headersFor(cookieA) } });
  await createClient({ title: "B's todo" }, { context: { headers: headersFor(cookieB) } });
});

describe("invariant 1 — unauthenticated access", () => {
  it("RPC list without any cookie rejects AUTH_UNAUTHORIZED", async () => {
    const error = await listClient({}, { context: { headers: new Headers() } }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ORPCError);
    expect((error as AnyOrpcError).code).toBe("AUTH_UNAUTHORIZED");
  });

  it("RPC list with a bogus token rejects AUTH_UNAUTHORIZED", async () => {
    const error = await listClient(
      {},
      { context: { headers: headersFor("bogus-value.SIGNATURE") } },
    ).catch((e: unknown) => e);
    expect((error as AnyOrpcError).code).toBe("AUTH_UNAUTHORIZED");
  });
});

describe("invariant 2 — cross-tenant IDOR", () => {
  let todoOfAId = "";

  it("resolves A's todo id through A's session", async () => {
    const todosOfA = (await listClient(
      {},
      {
        context: { headers: headersFor(cookieA) },
      },
    )) as { id: string; title: string }[];
    const first = todosOfA[0];
    expect(first?.title).toBe("A's todo");
    todoOfAId = first?.id ?? "";
  });

  it("B toggling A's todo fails with AUTH_FORBIDDEN (forbidden_or_not_found)", async () => {
    const error = await toggleClient(
      { id: todoOfAId },
      { context: { headers: headersFor(cookieB) } },
    ).catch((e: unknown) => e);
    expect((error as AnyOrpcError).code).toBe("AUTH_FORBIDDEN");
    const errorData = (error as AnyOrpcError).data as { reason?: string } | undefined;
    expect(errorData?.reason).toBe("forbidden_or_not_found");
  });

  it("A's row is left intact after the rejected toggle", async () => {
    const rows = await db.select().from(todosTable);
    const rowA = rows.find((row) => row.title === "A's todo");
    expect(rowA?.completed).toBe(false);
  });

  it("B deleting A's todo fails the same way (dal level)", async () => {
    const sessionBResult = await authDal.getSession(headersFor(cookieB));
    if (!sessionBResult.ok || sessionBResult.data === null) {
      throw new Error("fixture: session B missing");
    }
    await expect(dal.deleteTodo(sessionBResult.data, { id: todoOfAId })).rejects.toMatchObject({
      code: "AUTH_FORBIDDEN",
      details: { reason: "forbidden_or_not_found" },
    });
  });
});

describe("invariant 3 — two-session cache-bleed isolation", () => {
  it("A and B never see each other's todos, back to back", async () => {
    const a = (await listClient(
      {},
      {
        context: { headers: headersFor(cookieA) },
      },
    )) as { id: string; title: string }[];
    const b = (await listClient(
      {},
      {
        context: { headers: headersFor(cookieB) },
      },
    )) as { id: string; title: string }[];
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]?.title).toBe("A's todo");
    expect(b[0]?.title).toBe("B's todo");
    const idsA = new Set(a.map((todo) => todo.id));
    for (const todo of b) {
      expect(idsA.has(todo.id)).toBe(false);
    }
  });
});

describe("invariant 4 — infrastructure failures are never null", () => {
  it("a dropped auth backend yields AUTH_INFRA_ERROR, not an empty list", async () => {
    // Simulate the session backend dying: DROP the table so the lookup query
    // itself fails (deleting rows would correctly mean "signed out").
    await db.run(sql.raw(`DROP TABLE "session"`));
    const error = await listClient({}, { context: { headers: headersFor(cookieA) } }).catch(
      (e: unknown) => e,
    );
    expect((error as AnyOrpcError).code).toBe("AUTH_INFRA_ERROR");
    // Sanity: restored backend (re-login) returns a valid empty list again.
    await ensureSchema(db);
    const reLogin = await auth.api.signInEmail({
      body: { email: "user-a@orion.dev", password: PASSWORD },
      returnHeaders: true,
    });
    cookieA = signedCookieFrom(reLogin.headers);
    const todos = (await listClient(
      {},
      {
        context: { headers: headersFor(cookieA) },
      },
    )) as { title: string }[];
    expect(Array.isArray(todos)).toBe(true);
    expect(todos.some((todo) => todo.title === "A's todo")).toBe(true);
  });
});
