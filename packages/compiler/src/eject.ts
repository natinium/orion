import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Project } from "ts-morph";
import { flushVfsWithGuardrails } from "./guardrails/flush";
import type { FlushOptions, FlushResult } from "./guardrails/flush";
import { resolveOrionNextSrc } from "./templates-loader";
import { createVfs, walkRealDirectory } from "./vfs";

/**
 * `orion eject` — inlines the minimal `@orionstack/next` + kernel helpers
 * into the target project so it can evolve without the packages:
 *
 * 1. Copies the helper sources (`query`, `query-client`, `client`, `auth-dal`,
 *    `mcp`) plus a trimmed kernel subset (`core` — errors, results, exit
 *    codes, session DTOs) into `src/lib/orion/`, rewriting their internal
 *    `@orionstack/core` imports to the local `./core` module.
 * 2. Rewrites every `@orionstack/next`, `@orionstack/next/client`, and
 *    `@orionstack/core` import across the project's `src/` to the local
 *    barrel (`@/lib/orion`, `@/lib/orion/client`, `@/lib/orion/core`).
 * 3. Removes both packages from `package.json` dependencies.
 *
 * The flush chain treats the new files as regular writes; existing user
 * files (rewritten imports) surface as conflicts exactly like every other
 * compiler surface, so `--dry-run`/`--diff` previews stay faithful.
 */

/** Options for {@link runEject} (composes its own VFS). */
export interface EjectOptions extends Omit<FlushOptions, "vfs"> {
  readonly projectRoot: string;
}

/** Result of {@link runEject}. */
export interface EjectResult {
  readonly flush: FlushResult;
  /** Number of project imports rewritten to `@/lib/orion/*`. */
  readonly rewrittenImports: number;
}

/** Helper source files copied from @orionstack/next. */
const NEXT_HELPER_FILES = [
  "client.ts",
  "query-client.tsx",
  "query.tsx",
  "auth-dal.ts",
  "mcp.ts",
] as const;

/**
 * Runs the eject: inline helpers, rewrite imports, clean package.json, then
 * flush through the guardrails.
 */
export async function runEject(options: EjectOptions): Promise<EjectResult> {
  const nextSrc = resolveOrionNextSrc();
  const vfs = createVfs();
  const projectRoot = options.projectRoot;

  // ── 1. Inline kernel subset + next helpers ─────────────────────────
  vfs.writeFile("src/lib/orion/core.ts", kernelSubsetSource());

  for (const helper of NEXT_HELPER_FILES) {
    const source = readFileSync(join(nextSrc, helper), "utf8");
    vfs.writeFile(`src/lib/orion/${helper}`, rewriteCoreImports(source));
  }

  vfs.writeFile(
    "src/lib/orion/index.ts",
    [
      "/**",
      " * Local Orion runtime barrel — created by `orion eject`.",
      " * Replaces `@orionstack/next` (server entry). Client components import",
      " * from `@/lib/orion/client` instead of `@orionstack/next/client`.",
      " */",
      'export { createDalSessionGuard } from "./auth-dal";',
      'export type { DalSessionResolver } from "./auth-dal";',
      'export { computeToolDescriptorHash, verifyMcpLockfile, withOrionMcpAuth } from "./mcp";',
      'export type { McpLockfile, OrionMcpAuthOptions, OrionToolDescriptor } from "./mcp";',
      'export { createOrionQueryClient, dehydrateOrionQueryClient, getServerQueryClient } from "./query";',
      "",
    ].join("\n"),
  );

  // ── 2. Rewrite project imports across src/ ─────────────────────────
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    useInMemoryFileSystem: true,
  });
  let rewrittenImports = 0;
  for (const filePath of walkRealDirectory(join(projectRoot, "src"), {
    excludeSegments: ["node_modules", ".next"],
  })) {
    if (!/\.(ts|tsx|mts)$/.test(filePath)) {
      continue;
    }
    const relative = filePath.slice(projectRoot.length + 1);
    if (relative.startsWith("src/lib/orion/")) {
      continue; // never rewrite the freshly inlined helpers themselves
    }
    const sourceFile = project.createSourceFile(relative, readFileSync(filePath, "utf8"), {
      overwrite: true,
    });
    let fileChanged = false;
    for (const declaration of sourceFile.getImportDeclarations()) {
      const specifier = declaration.getModuleSpecifierValue();
      const replacement = ejectedSpecifier(specifier);
      if (replacement !== null) {
        declaration.setModuleSpecifier(replacement);
        fileChanged = true;
        rewrittenImports += 1;
      }
    }
    if (fileChanged) {
      vfs.writeFile(relative, sourceFile.getFullText());
    }
  }

  // ── 3. Clean package.json ──────────────────────────────────────────
  const packageJsonPath = join(projectRoot, "package.json");
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<string, unknown>;
  const cleaned: Record<string, unknown> = { ...packageJson };
  for (const section of ["dependencies", "devDependencies"] as const) {
    const deps = cleaned[section];
    if (typeof deps === "object" && deps !== null) {
      const filtered = Object.fromEntries(
        Object.entries(deps as Record<string, string>).filter(
          ([name]) => name !== "@orionstack/next" && name !== "@orionstack/core",
        ),
      );
      cleaned[section] = filtered;
    }
  }
  vfs.writeFile("package.json", `${JSON.stringify(cleaned, null, 2)}\n`);

  const flush = await flushVfsWithGuardrails({ ...options, vfs });
  return { flush, rewrittenImports };
}

/** Local specifier for an `@orionstack/*` import (null when untouched). */
function ejectedSpecifier(specifier: string): string | null {
  if (specifier === "@orionstack/next") {
    return "@/lib/orion";
  }
  if (specifier === "@orionstack/next/client") {
    return "@/lib/orion/client";
  }
  if (specifier === "@orionstack/core") {
    return "@/lib/orion/core";
  }
  return null;
}

/** Rewrites `@orionstack/core` imports inside inlined helper sources. */
function rewriteCoreImports(source: string): string {
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("helper.ts", source);
  for (const declaration of sourceFile.getImportDeclarations()) {
    if (declaration.getModuleSpecifierValue() === "@orionstack/core") {
      declaration.setModuleSpecifier("./core");
    }
  }
  return sourceFile.getFullText();
}

/**
 * Trimmed kernel subset: errors, results, exit codes, squat guard, and the
 * wire-stable session DTOs — everything `@orionstack/*` consumers actually
 * import, in one dependency-free module.
 */
function kernelSubsetSource(): string {
  return KERNEL_SUBSET;
}

const KERNEL_SUBSET = `/**
 * Local Orion kernel subset — created by \`orion eject\`.
 * Contains exactly the \`@orionstack/core\` surface ejected apps use:
 * error/result contracts, exit codes, and wire-stable session DTOs.
 */

/** Process exit codes used by every Orion CLI command and harness session. */
/** MCP specification revision the generated MCP surfaces target. */
export const ORION_MCP_SPEC_VERSION = "2025-11-25";

export const EXIT_CODES = {
  ABORTED_CONFIRMATION: 3,
  OK: 0,
  RUNTIME_ERROR: 1,
  SECURITY_VIOLATION: 4,
  VALIDATION_OR_MISSING_FLAGS: 2,
} as const;

/** Stable machine-readable error codes surfaced by every Orion surface. */
export type OrionErrorCode =
  | "ABORTED"
  | "AUTH_FORBIDDEN"
  | "AUTH_INFRA_ERROR"
  | "AUTH_UNAUTHORIZED"
  | "COMPATIBILITY_ERROR"
  | "CONFIG_INVALID"
  | "DECISION_UNSUPPORTED_BOX"
  | "DEPENDENCY_SQUAT_BLOCKED"
  | "MCP_AUDIENCE_REJECTED"
  | "MCP_LOCK_MISMATCH"
  | "MANIFEST_CORRUPT"
  | "MISSING_REQUIRED_FLAGS"
  | "PATH_VIOLATION";

/** Construction options for {@link OrionError}. */
export interface OrionErrorOptions {
  readonly cause?: unknown;
  readonly code: OrionErrorCode;
  readonly details?: Record<string, unknown>;
  readonly exitCode?: (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
  readonly fixCommand?: string;
}

/** The single error type every Orion surface throws and serializes. */
export class OrionError extends Error {
  readonly code: OrionErrorCode;
  readonly exitCode: (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
  readonly fixCommand: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, options: OrionErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OrionError";
    this.code = options.code;
    this.exitCode = options.exitCode ?? EXIT_CODES.RUNTIME_ERROR;
    this.fixCommand = options.fixCommand;
    this.details = options.details;
  }

  toJson(): { readonly ok: false; readonly error: { readonly code: OrionErrorCode; readonly details: Record<string, unknown> | undefined; readonly fixCommand: string | undefined; readonly message: string } } {
    return {
      ok: false,
      error: {
        code: this.code,
        details: this.details,
        fixCommand: this.fixCommand,
        message: this.message,
      },
    };
  }
}

/** Discriminated result union — infrastructure failures are never \`null\`. */
export type Result<T, E = OrionError> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: E };

/** Wraps a successful value in a {@link Result}. */
export function ok<T>(data: T): Result<T, never> {
  return { ok: true, data };
}

/** Wraps a failure in a {@link Result}. */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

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
  readonly createdAt: string;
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

/**
 * Auth session contract every Orion auth surface implements — identical to
 * the \`@orionstack/core\` AuthSessionContract interface.
 */
export interface AuthSessionContract {
  getSession(headers: Headers): Promise<Result<OrionSessionDto | null>>;
  requireRole(headers: Headers, roles: readonly string[]): Promise<OrionSessionDto>;
  requireSession(headers: Headers): Promise<OrionSessionDto>;
}

// NOTE: The squat guard blocklist is intentionally NOT inlined here — it is
// a compile-time tooling concern (see @orionstack/core).
`;
