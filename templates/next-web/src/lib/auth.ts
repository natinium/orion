import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, organization } from "better-auth/plugins";
import { createDalSessionGuard } from "@orionstack/next";
import type { OrionSessionDto } from "@orionstack/core";
import { db } from "@/db";
import * as dbSchema from "@/db/schema";
import { env } from "@/env";

/**
 * Better Auth instance for the reference template.
 *
 * - drizzle adapter over the Orion DB binding (sqlite/libSQL provider)
 * - email + password with explicit session cookie cache TTL
 * - organization plugin (multi-tenant groundwork)
 * - bearer plugin: lets `/api/mcp` verify `Authorization: Bearer <token>`
 *   through the same session store — cookies are still never accepted there
 *   (see `withOrionMcpAuth`).
 */
/**
 * `next build` prerenders the static shell with NODE_ENV=production and
 * NEXT_PHASE=phase-production-build, before any real env file is in play.
 * Better Auth refuses its well-known default secret in production — which
 * is correct — but that refusal spammed `next build` stderr (6×
 * `[BetterAuthError]: You are using the default secret…`, Task 08 D3.3).
 *
 * Resolution matrix (secret passed to `betterAuth`):
 * - BETTER_AUTH_SECRET set (any env)      → the real secret
 * - dev/test or the BUILD phase           → the validated env default
 *   (`orion-local-development-secret-00001` — NOT a value Better Auth
 *   rejects; `orion init` writes a fresh random secret into .env anyway)
 * - production RUNTIME without the env var → NO secret passed: Better Auth
 *   then fails loudly at boot instead of silently running on a fallback.
 */
const IS_PRODUCTION_RUNTIME =
  env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build";
const HAS_CONFIGURED_SECRET =
  process.env.BETTER_AUTH_SECRET !== undefined && process.env.BETTER_AUTH_SECRET.trim() !== "";

export const auth = betterAuth({
  baseURL: env.NEXT_PUBLIC_APP_URL,
  trustedOrigins: [env.NEXT_PUBLIC_APP_URL],
  ...(IS_PRODUCTION_RUNTIME && !HAS_CONFIGURED_SECRET ? {} : { secret: env.BETTER_AUTH_SECRET }),
  database: drizzleAdapter(db, { provider: "sqlite", schema: dbSchema }),
  emailAndPassword: { enabled: true },
  rateLimit: {
    // Better Auth enables its memory-backed limiter in production. It also
    // hard-codes a 3-per-10s special rule for credential paths; the
    // customRules below run last and override it, so deployments state their
    // own ceiling through the validated env knob (the E2E suite, which
    // signs up several users inside one window, uses the same knob).
    window: 60,
    max: env.ORION_AUTH_RATE_LIMIT_MAX ?? 10,
    customRules: {
      "/sign-in/email": { window: 60, max: env.ORION_AUTH_RATE_LIMIT_MAX ?? 10 },
      "/sign-up/email": { window: 60, max: env.ORION_AUTH_RATE_LIMIT_MAX ?? 10 },
    },
  },
  session: {
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60,
    },
  },
  plugins: [organization(), bearer()],
});

/**
 * Maps a Better Auth session to the wire-stable `OrionSessionDto` contract.
 * Roles: `user` always; `member` when an organization is active in the
 * session (org-scoped RBAC groundwork for `requireRole`).
 */
function toOrionSessionDto(result: OrionAuthSession): OrionSessionDto {
  const roles = ["user"];
  if (result.session.activeOrganizationId) {
    roles.push("member");
  }
  return {
    session: {
      activeOrganizationId: result.session.activeOrganizationId ?? null,
      createdAt: result.session.createdAt.toISOString(),
      expiresAt: result.session.expiresAt.toISOString(),
      ipAddress: result.session.ipAddress ?? null,
      sessionId: result.session.id,
      userAgent: result.session.userAgent ?? null,
    },
    user: {
      email: result.user.email,
      id: result.user.id,
      image: result.user.image ?? null,
      metadata: {},
      name: result.user.name,
      roleScopes: roles.map((role) => ({ role, scopes: [role] })),
      roles,
    },
  };
}

/**
 * The DAL session guard wired to Better Auth. This is the ONLY place in the
 * app that talks to the auth backend — every DAL and route handler calls
 * `authDal`, so infra-vs-unauthenticated semantics live in exactly one file.
 */
export const authDal = createDalSessionGuard({
  async resolveSession(headers) {
    const result = await auth.api.getSession({ headers });
    if (!result || !result.user) {
      return null;
    }
    return toOrionSessionDto(result);
  },
});

type OrionAuthSession = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;
