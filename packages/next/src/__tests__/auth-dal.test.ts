import { OrionError } from "@orionstack/core";
import { describe, expect, it } from "vitest";
import { createDalSessionGuard, type DalSessionResolver } from "../auth-dal";

function sessionFor(id: string, roles: readonly string[] = ["user"]) {
  return {
    session: {
      activeOrganizationId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-12-31T00:00:00.000Z",
      ipAddress: null,
      sessionId: `sess-${id}`,
      userAgent: null,
    },
    user: {
      email: `${id}@orion.dev`,
      id,
      image: null,
      metadata: {},
      name: null,
      roleScopes: roles.map((role) => ({ role, scopes: [role] })),
      roles,
    },
  };
}

const HEADERS = new Headers({ cookie: "better-auth.session_token=t" });

describe("createDalSessionGuard — getSession", () => {
  it("returns ok(session) when the resolver finds a session", async () => {
    const session = sessionFor("alice");
    const resolver: DalSessionResolver = { resolveSession: async () => session };
    const guard = createDalSessionGuard(resolver);
    const result = await guard.getSession(HEADERS);
    expect(result).toEqual({ ok: true, data: session });
  });

  it("returns ok(null) strictly when no session exists", async () => {
    const resolver: DalSessionResolver = { resolveSession: async () => null };
    const guard = createDalSessionGuard(resolver);
    const result = await guard.getSession(HEADERS);
    expect(result).toEqual({ ok: true, data: null });
  });

  it("converts resolver exceptions into err(AUTH_INFRA_ERROR) — never ok(null)", async () => {
    const boom = new Error("connection refused");
    const resolver: DalSessionResolver = {
      resolveSession: async () => {
        throw boom;
      },
    };
    const guard = createDalSessionGuard(resolver);
    const result = await guard.getSession(HEADERS);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("AUTH_INFRA_ERROR");
      expect(result.error.message).toContain("infrastructure");
      expect(result.error.details?.causeName).toBe("Error");
    }
  });
});

describe("createDalSessionGuard — requireSession", () => {
  it("unwraps an existing session", async () => {
    const session = sessionFor("bob");
    const guard = createDalSessionGuard({ resolveSession: async () => session });
    await expect(guard.requireSession(HEADERS)).resolves.toBe(session);
  });

  it("throws AUTH_UNAUTHORIZED when there is no session", async () => {
    const guard = createDalSessionGuard({ resolveSession: async () => null });
    await expect(guard.requireSession(HEADERS)).rejects.toMatchObject({
      code: "AUTH_UNAUTHORIZED",
    });
  });

  it("propagates AUTH_INFRA_ERROR (not AUTH_UNAUTHORIZED) when infra dies", async () => {
    const guard = createDalSessionGuard({
      resolveSession: async () => {
        throw new Error("database timed out");
      },
    });
    const error = await guard.requireSession(HEADERS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OrionError);
    expect((error as OrionError).code).toBe("AUTH_INFRA_ERROR");
  });
});

describe("createDalSessionGuard — requireRole", () => {
  it("returns the session when one of the allowed roles matches", async () => {
    const session = sessionFor("carol", ["admin", "user"]);
    const guard = createDalSessionGuard({ resolveSession: async () => session });
    await expect(guard.requireRole(HEADERS, ["admin"])).resolves.toBe(session);
  });

  it("throws AUTH_FORBIDDEN when no role matches", async () => {
    const session = sessionFor("dave", ["user"]);
    const guard = createDalSessionGuard({ resolveSession: async () => session });
    const error = await guard.requireRole(HEADERS, ["admin"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OrionError);
    expect((error as OrionError).code).toBe("AUTH_FORBIDDEN");
    expect((error as OrionError).details).toEqual({
      requiredRoles: ["admin"],
      sessionRoles: ["user"],
    });
  });

  it("still requires a session before any role check", async () => {
    const guard = createDalSessionGuard({ resolveSession: async () => null });
    await expect(guard.requireRole(HEADERS, [])).rejects.toMatchObject({
      code: "AUTH_UNAUTHORIZED",
    });
  });
});
