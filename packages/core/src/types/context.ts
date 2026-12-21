/**
 * Nominal, wire-stable DTOs shared across every Orion surface.
 *
 * These are explicitly named (rather than anonymous structural shapes) so
 * `tsc --declaration` can always name every type that leaks into a public
 * signature — preventing TS4023 "cannot be named without a reference" errors
 * in consumer declaration emit.
 */

/** A named role plus the permission scopes it grants. */
export interface OrionRoleScope {
  readonly role: string;
  readonly scopes: readonly string[];
}

/** Transport-safe projection of an Orion user. */
export interface OrionUserDto {
  readonly email: string;
  readonly id: string;
  readonly image: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly name: string | null;
  readonly roleScopes: readonly OrionRoleScope[];
  readonly roles: readonly string[];
}

/** Transport-safe projection of the active session metadata. */
export interface OrionSessionInfo {
  readonly activeOrganizationId: string | null;
  /** ISO-8601 timestamp. */
  readonly createdAt: string;
  /** ISO-8601 timestamp. */
  readonly expiresAt: string;
  readonly ipAddress: string | null;
  readonly sessionId: string;
  readonly userAgent: string | null;
}

/** Transport-safe session envelope returned by every auth surface. */
export interface OrionSessionDto {
  readonly session: OrionSessionInfo;
  readonly user: OrionUserDto;
}
