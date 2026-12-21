import {
  err,
  ok,
  OrionError,
  type AuthSessionContract,
  type OrionSessionDto,
  type Result,
} from "@orionstack/core";

/**
 * The single integration point between an Orion app's auth backend and the
 * DAL guard. Implementations adapt any session store (Better Auth, a gateway
 * lookup, a JWT verifier) to a plain async lookup.
 *
 * Contract: resolveSession returns `null` ONLY when there is genuinely no
 * authenticated session. Anything that fails — timeouts, dead connections,
 * corrupt rows — must THROW. The guard converts that into
 * `AUTH_INFRA_ERROR`, never into a signed-out response.
 */
export interface DalSessionResolver {
  resolveSession(headers: Headers): Promise<OrionSessionDto | null>;
}

/**
 * Builds the {@link AuthSessionContract} used by every generated DAL module.
 *
 * Anti-null-swallowing guarantees:
 * - `getSession` → `ok(null)` strictly means "no session"; resolver throws
 *   become `err(AUTH_INFRA_ERROR)` with the original cause attached.
 * - `requireSession` throws `AUTH_INFRA_ERROR` (propagated) or
 *   `AUTH_UNAUTHORIZED` (no session) — callers can `catch` and respond 500
 *   vs 401 correctly.
 * - `requireRole` throws `AUTH_FORBIDDEN` when the session exists but none
 *   of the allowed roles match.
 */
export function createDalSessionGuard(resolver: DalSessionResolver): AuthSessionContract {
  const getSession = async (headers: Headers): Promise<Result<OrionSessionDto | null>> => {
    let session: OrionSessionDto | null;
    try {
      session = await resolver.resolveSession(headers);
    } catch (cause) {
      return err(
        new OrionError("Authentication infrastructure failure: the session resolver threw.", {
          cause,
          code: "AUTH_INFRA_ERROR",
          details: {
            causeName: cause instanceof Error ? cause.name : typeof cause,
            hint: "A database outage must never look like a signed-out user.",
          },
        }),
      );
    }
    return ok(session);
  };

  const requireSession = async (headers: Headers): Promise<OrionSessionDto> => {
    const result = await getSession(headers);
    if (!result.ok) {
      throw result.error;
    }
    if (result.data === null) {
      throw new OrionError("Authentication required: no active session.", {
        code: "AUTH_UNAUTHORIZED",
        details: { hint: "Callers should respond with 401." },
      });
    }
    return result.data;
  };

  const requireRole = async (
    headers: Headers,
    roles: readonly string[],
  ): Promise<OrionSessionDto> => {
    const session = await requireSession(headers);
    const allowed = new Set(roles);
    if (!session.user.roles.some((role) => allowed.has(role))) {
      throw new OrionError(
        `Forbidden: session roles [${session.user.roles.join(", ") || "none"}] do not match [${roles.join(", ")}].`,
        {
          code: "AUTH_FORBIDDEN",
          details: { requiredRoles: [...roles], sessionRoles: [...session.user.roles] },
        },
      );
    }
    return session;
  };

  return { getSession, requireRole, requireSession };
}
