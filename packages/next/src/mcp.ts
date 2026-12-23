import { createHash, timingSafeEqual } from "node:crypto";

import { OrionError, type OrionSessionDto } from "@orionstack/core";

/**
 * `2025-11-25` MCP spec support for Orion apps:
 * - deterministic SHA-256 descriptor pinning (`.orion/mcp-lock.json`),
 * - bearer-only transport with RFC 8707 audience enforcement — cookies are
 *   never accepted on the MCP surface.
 */

/** The lockable identity of one MCP tool. */
export interface OrionToolDescriptor {
  /** Human-facing description; tampering invalidates the lock digest. */
  readonly description: string;
  /** Canonical JSON Schema (serializable, no functions) for the tool input. */
  readonly inputSchemaJson: unknown;
  readonly name: string;
}

/** Mapping of tool name → pinned SHA-256 descriptor digest. */
export type McpLockfile = Readonly<Record<string, string>>;

/** Stable JSON with recursively sorted object keys (arrays keep their order). */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, v]) => v !== undefined,
  );
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * Deterministic SHA-256 over a tool descriptor. Key order in
 * `inputSchemaJson` is irrelevant; array order is significant. Two builds of
 * the same tool MUST produce the same digest — this is what makes the
 * `.orion/mcp-lock.json` reproducible across machines.
 */
export function computeToolDescriptorHash(tool: OrionToolDescriptor): string {
  return createHash("sha256").update(canonicalJson(tool), "utf8").digest("hex");
}

function digestEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Verifies every registered tool matches its pinned digest and that the
 * lockfile contains no unregistered (poisoned or stale) entries. Throws
 * `MCP_LOCK_MISMATCH` listing every violation — Orion refuses to serve an
 * MCP surface whose descriptors drifted from the reviewed lockfile.
 */
export function verifyMcpLockfile(
  tools: readonly OrionToolDescriptor[],
  lockfile: McpLockfile,
): void {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const tool of tools) {
    seen.add(tool.name);
    const pinned = lockfile[tool.name];
    if (pinned === undefined) {
      problems.push(`tool "${tool.name}" is not pinned in the lockfile`);
      continue;
    }
    const actual = computeToolDescriptorHash(tool);
    if (!digestEquals(actual, pinned)) {
      problems.push(
        `tool "${tool.name}" descriptor hash ${actual} does not match pinned ${pinned}`,
      );
    }
  }

  for (const pinnedName of Object.keys(lockfile)) {
    if (!seen.has(pinnedName)) {
      problems.push(`lockfile entry "${pinnedName}" has no registered tool`);
    }
  }

  if (problems.length > 0) {
    throw new OrionError(
      `MCP tool descriptor lockfile mismatch (${problems.length} violation(s)).`,
      { code: "MCP_LOCK_MISMATCH", details: { problems } },
    );
  }
}

/** Options for {@link withOrionMcpAuth}. */
export interface OrionMcpAuthOptions {
  /**
   * RFC 8707 resource indicator for this MCP endpoint (absolute URI). Passed
   * to `verifyBearerToken` as the expected audience.
   */
  readonly resourceUri: string;
  /**
   * Verifies a raw bearer token against the expected audience.
   * Return `null` for unknown/expired tokens. Throw an `OrionError` with
   * `MCP_AUDIENCE_REJECTED` when the token is valid but bound to a different
   * resource — the wrapper surfaces it verbatim with a 401.
   */
  readonly verifyBearerToken: (
    token: string,
    expectedAudience: string,
  ) => Promise<OrionSessionDto | null>;
}

function unauthorizedResponse(request: Request, json: unknown): Response {
  const origin = new URL(request.url).origin;
  return new Response(JSON.stringify(json), {
    headers: {
      "content-type": "application/json",
      "www-authenticate": `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/mcp.json"`,
    },
    status: 401,
  });
}

/**
 * Wraps an MCP request handler with the `2025-11-25` transport rules:
 *
 * 1. Bearer-only: requests authenticated only by session cookies fail with
 *    401 and a `WWW-Authenticate` header pointing at `/.well-known/mcp.json`.
 * 2. RFC 8707 audience: the expected audience is always
 *    `options.resourceUri`; the verifier decides token validity.
 * 3. No credential leakage: the inbound `Authorization` header is stripped
 *    before the verified session and a sanitized request reach the handler.
 */
export function withOrionMcpAuth(
  handler: (request: Request, session: OrionSessionDto) => Promise<Response>,
  options: OrionMcpAuthOptions,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    const authorization = request.headers.get("authorization");
    if (authorization === null || authorization.trim() === "") {
      return unauthorizedResponse(
        request,
        new OrionError("MCP transport requires an Authorization: Bearer token.", {
          code: "AUTH_UNAUTHORIZED",
          details: { discover: "/.well-known/mcp.json" },
        }).toJson(),
      );
    }

    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match === null || match[1] === undefined || match[1].trim() === "") {
      return unauthorizedResponse(
        request,
        new OrionError("Malformed Authorization header; expected 'Bearer <token>'.", {
          code: "AUTH_UNAUTHORIZED",
        }).toJson(),
      );
    }
    const token = match[1].trim();

    let session: OrionSessionDto | null;
    try {
      session = await options.verifyBearerToken(token, options.resourceUri);
    } catch (cause) {
      if (cause instanceof OrionError) {
        if (cause.code === "MCP_AUDIENCE_REJECTED") {
          return unauthorizedResponse(request, cause.toJson());
        }
        return new Response(JSON.stringify(cause.toJson()), {
          headers: { "content-type": "application/json" },
          status: 500,
        });
      }
      return new Response(
        JSON.stringify(
          new OrionError("Token verification infrastructure failure.", {
            cause,
            code: "AUTH_INFRA_ERROR",
          }).toJson(),
        ),
        { headers: { "content-type": "application/json" }, status: 500 },
      );
    }

    if (session === null) {
      return unauthorizedResponse(
        request,
        new OrionError("Bearer token rejected: unknown, expired, or revoked.", {
          code: "AUTH_UNAUTHORIZED",
        }).toJson(),
      );
    }

    // Strip credentials before the handler sees the request; the verified
    // session travels as a first-class argument instead.
    const sanitizedHeaders = new Headers(request.headers);
    sanitizedHeaders.delete("authorization");
    const sanitized =
      request.body === null
        ? new Request(request.url, {
            headers: sanitizedHeaders,
            method: request.method,
          })
        : new Request(request.url, {
            body: request.body,
            // Node requires duplex:'half' when streaming a request body.
            duplex: "half",
            headers: sanitizedHeaders,
            method: request.method,
          } as RequestInit);

    return handler(sanitized, session);
  };
}
