import { scanTextForSecretLiterals } from "@orionstack/testing";
import { SyntaxKind } from "ts-morph";
import { featureIdOf, isUnder, type ProjectScan, type ScannedFile } from "./ast-scanner";
import type { SecurityFinding } from "../types";

/**
 * The seven CVE-grounded static security rules. Every rule is a pure
 * function over a {@link ProjectScan} and returns POSIX-path findings with
 * actionable fix hints. Rule bodies favor precise AST checks with
 * conservative text fallbacks — a rule must never false-positive on the
 * reference template, and every vulnerable shape in
 * `fixtures/security-negative-app` must be caught.
 */

/** Builder helper for file-level findings. */
function finding(
  ruleId: string,
  file: string,
  line: number,
  message: string,
  fixHint: string,
  severity: "error" | "warn" = "error",
): SecurityFinding {
  return { file, fixHint, line, message, ruleId, severity };
}

/** 1-based line of the first match of a pattern in normalized (LF) text. */
function lineOf(text: string, pattern: RegExp): number {
  const match = pattern.exec(text);
  if (match === null) {
    return 0;
  }
  return text.slice(0, match.index).split("\n").length;
}

// ── Rule 1: orion/no-proxy-authz ──────────────────────────────────────

/**
 * Next.js proxy (formerly middleware) must stay dependency-free: importing
 * auth/session/db machinery creates an authorization gate on a layer whose
 * bypass headers (`x-middleware-subrequest`, CVE-2025-29927) are forgeable.
 * Authorization belongs in route handlers and DAL guards.
 */
const PROXY_FORBIDDEN_SPECIFIERS = new Set(["@/db", "@/lib/auth", "better-auth"]);
const PROXY_FORBIDDEN_TEXT = [
  /requireSession\s*\(/,
  /requireRole\s*\(/,
  /\bauth\(\)\s*\./,
  /\bgetSession\w*\s*\(/,
  /\bgetUser\b/,
];
function ruleNoProxyAuthz(scan: ProjectScan): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const file of scan.proxyFiles) {
    for (const specifier of file.imports) {
      const base = specifier.replace(/\.js$/, "");
      if (PROXY_FORBIDDEN_SPECIFIERS.has(base) || base.startsWith("better-auth")) {
        findings.push(
          finding(
            "orion/no-proxy-authz",
            file.relPath,
            lineOf(
              file.text,
              new RegExp(`["']${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`),
            ),
            `proxy imports "${specifier}" — proxy-layer authorization is bypassable (x-middleware-subrequest, CVE-2025-29927).`,
            "Keep src/proxy.ts dependency-free; authorize in route handlers and DAL guards.",
          ),
        );
      }
    }
    for (const pattern of PROXY_FORBIDDEN_TEXT) {
      if (pattern.test(file.text)) {
        findings.push(
          finding(
            "orion/no-proxy-authz",
            file.relPath,
            lineOf(file.text, pattern),
            `proxy performs a session/authorization check (${pattern.source}).`,
            "Keep src/proxy.ts dependency-free; authorize in route handlers and DAL guards.",
          ),
        );
      }
    }
  }
  return findings;
}

// ── Rule 2: orion/no-db-outside-dal ───────────────────────────────────

/**
 * Drizzle query runners must stay inside the DAL: `src/db/**`, the auth
 * bridge (`src/lib/auth.ts`), and feature DAL files. UI/route surfaces talk
 * to DAL or RPC procedures — never to the database directly.
 */
function ruleNoDbOutsideDal(scan: ProjectScan): SecurityFinding[] {
  const surfaces: readonly ScannedFile[] = [
    ...scan.appFiles,
    ...scan.componentFiles,
    ...scan.featureFiles.filter((file) => {
      const rel = file.relPath;
      const featurePrefix = `src/features/${featureIdOf(rel) ?? ""}/`;
      return rel.startsWith(featurePrefix) && /\/(api|table|form)\.(ts|tsx)$/.test(rel);
    }),
  ];
  const findings: SecurityFinding[] = [];
  for (const file of surfaces) {
    for (const specifier of file.imports) {
      const base = specifier.replace(/\.js$/, "");
      const isDb =
        base === "@/db" ||
        base.startsWith("@/db/") ||
        base === "drizzle-orm" ||
        base.startsWith("drizzle-orm/");
      if (!isDb) {
        continue;
      }
      findings.push(
        finding(
          "orion/no-db-outside-dal",
          file.relPath,
          lineOf(
            file.text,
            new RegExp(`["']${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`),
          ),
          `UI/route surface imports the database runner "${specifier}" directly.`,
          "Move the query into the feature's dal.ts (or src/db) and expose an RPC/api function.",
        ),
      );
    }
  }
  return findings;
}

// ── Rule 3: orion/no-raw-mcp-registration ─────────────────────────────

/**
 * MCP tool registration must flow through Orion's locked pipeline: the
 * generated registry (`src/lib/orion/**`), the transport route
 * (`src/app/api/mcp/**`), or feature helper modules (`src/features/<id>/mcp.ts`
 * whose descriptor arrays are SHA-256-pinned in `.orion/mcp-lock.json`).
 * Raw `new McpServer` / `.registerTool(` / `.tool(` anywhere else creates
 * un-audited tool surfaces.
 */
const MCP_REGISTRATION_PATTERN = /\b(?:new\s+\w*McpServer|\.(?:registerTool|tool)\s*\()/;
function ruleNoRawMcpRegistration(scan: ProjectScan): SecurityFinding[] {
  const allowed = (relPath: string): boolean =>
    isUnder(relPath, [
      "src/app/api/mcp",
      "src/lib/orion",
      "src/lib/mcp",
      "src/features",
      "src/__tests__",
    ]);
  const findings: SecurityFinding[] = [];
  for (const file of scan.files) {
    if (allowed(file.relPath)) {
      continue;
    }
    const match = MCP_REGISTRATION_PATTERN.exec(file.text);
    if (match !== null) {
      findings.push(
        finding(
          "orion/no-raw-mcp-registration",
          file.relPath,
          lineOf(file.text, MCP_REGISTRATION_PATTERN),
          "raw MCP registration outside Orion's locked pipeline.",
          "Register tools via src/features/<feature>/mcp.ts + `orion sync` so descriptors stay lockfile-pinned.",
        ),
      );
    }
  }
  return findings;
}

// ── Rule 4: orion/no-distdir-or-server-secrets ────────────────────────

/**
 * (a) `next.config.*` must not override `distDir` — a non-default dist dir
 * breaks the static mcp-lock import chain and re-opens the exposed-build
 * artifact class (GHSA-rq6j-fh97-5944). (b) `'use server'` files and feature
 * modules must not contain hardcoded secret literals.
 */
function ruleNoDistdirOrServerSecrets(scan: ProjectScan): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const file of scan.nextConfigFiles) {
    if (/\bdistDir\s*:/.test(file.text)) {
      findings.push(
        finding(
          "orion/no-distdir-or-server-secrets",
          file.relPath,
          lineOf(file.text, /\bdistDir\s*:/),
          "next.config overrides distDir — non-default dist dirs re-expose the build artifact class (GHSA-rq6j-fh97-5944).",
          "Remove the distDir override; rely on Orion's deploy-target build defaults.",
        ),
      );
    }
  }
  const secretSurfaces = scan.files.filter((file) => {
    if (isUnder(file.relPath, ["src/__tests__"])) {
      return false;
    }
    if (/["']use server["']/.test(file.text)) {
      return true;
    }
    return isUnder(file.relPath, ["src/features", "src/lib"]);
  });
  for (const file of secretSurfaces) {
    for (const hit of scanTextForSecretLiterals(file.text)) {
      findings.push(
        finding(
          "orion/no-distdir-or-server-secrets",
          file.relPath,
          hit.line,
          `hardcoded secret literal (${hit.kind}) in server-side code.`,
          "Move the credential into process env validated by src/env.ts (server-only) and rotate the exposed value.",
        ),
      );
    }
  }
  return findings;
}

// ── Rule 5: orion/no-cookie-in-use-cache ──────────────────────────────

/**
 * `"use cache"` scopes must stay request-independent: importing or calling
 * `cookies()`, `headers()`, or reading `authorization` inside a cache scope
 * poisons the cache across users.
 */
function ruleNoCookieInUseCache(scan: ProjectScan): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  for (const file of scan.files) {
    if (!/["']use cache["']/.test(file.text)) {
      continue;
    }
    const boundary = /(?:\b(?:cookies|headers)\s*\()|["']authorization["']/.exec(file.text);
    if (boundary !== null) {
      findings.push(
        finding(
          "orion/no-cookie-in-use-cache",
          file.relPath,
          lineOf(file.text, new RegExp(boundary[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
          '"use cache" scope touches per-request state (cookies()/headers()/authorization).',
          "Hoist the request-dependent read OUT of the cache scope (cache the static shell, stream the authed part in Suspense).",
        ),
      );
    }
  }
  return findings;
}

// ── Rule 6: orion/no-auth-header-passthrough ──────────────────────────

/**
 * Route handlers and feature MCP modules must not forward an inbound
 * `authorization` header into an outbound `fetch(...)` — the confused-deputy
 * class (MCP spec 2025-11-25). Outbound calls authenticate with their own
 * service credentials, never with the caller's bearer token.
 */
function ruleNoAuthHeaderPassthrough(scan: ProjectScan): SecurityFinding[] {
  const surfaces = [
    ...scan.appFiles.filter((file) => file.relPath.endsWith("route.ts")),
    ...scan.featureFiles.filter((file) => file.relPath.endsWith("mcp.ts")),
    ...scan.libFiles.filter((file) => file.relPath.endsWith("mcp.ts")),
  ];
  const findings: SecurityFinding[] = [];
  for (const file of surfaces) {
    const extractPattern =
      /headers\s*\.\s*get\s*\(\s*["'`]authorization["'`]\s*\)|["'`]authorization["'`]\s*\)\s*\?\?/i;
    const hasExtraction = extractPattern.test(file.text);
    if (!hasExtraction) {
      continue;
    }
    // Outbound fetch whose argument text references authorization.
    const fetchPattern = /fetch\s*\(([^;]{0,400}?)\)/gis;
    for (const match of file.text.matchAll(fetchPattern)) {
      if (/authorization/i.test(match[1] ?? "")) {
        findings.push(
          finding(
            "orion/no-auth-header-passthrough",
            file.relPath,
            lineOf(
              file.text,
              new RegExp(match[0].slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
            ),
            "inbound authorization header is forwarded into an outbound fetch (confused-deputy, MCP 2025-11-25).",
            "Authenticate outbound calls with their own service credentials; never relay the caller's bearer token.",
          ),
        );
        break;
      }
    }
  }
  return findings;
}

// ── Rule 7: orion/no-unbounded-retry ──────────────────────────────────

/**
 * Retry loops around `fetch` or AI SDK calls must be bounded: a `while(true)`
 * (or unbounded `for`) without `maxRetries`, `AbortSignal`, or `timeout`
 * near the call can pin the event loop and burn the deploy budget.
 */
function ruleNoUnboundedRetry(scan: ProjectScan): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const boundPattern =
    /maxRetries|abortSignal|AbortSignal|timeout|attempt|retries\s*[+<>=]|Date\.now\(\)/;
  for (const file of scan.files) {
    const sourceFile = file.getSourceFile();
    for (const statement of sourceFile.getDescendantsOfKind(SyntaxKind.WhileStatement)) {
      const conditionText = statement.getExpression().getText();
      if (!/^\s*(?:true|1)\s*$/.test(conditionText)) {
        continue;
      }
      const bodyText = statement.getText();
      if (
        !/\bfetch\s*\(|\b(?:generateText|streamText|experimental_decide|generateObject)\s*\(/.test(
          bodyText,
        )
      ) {
        continue;
      }
      if (!boundPattern.test(bodyText)) {
        findings.push(
          finding(
            "orion/no-unbounded-retry",
            file.relPath,
            statement.getStartLineNumber(),
            "`while (true)` retry loop around fetch/AI SDK calls without a maxRetries/AbortSignal/timeout bound.",
            "Bound the loop: maxRetries option, AbortSignal.timeout(ms), or an attempt counter with backoff.",
          ),
        );
      }
    }
  }
  return findings;
}

/** All seven rules in execution order. */
export const STATIC_RULES: readonly ((scan: ProjectScan) => SecurityFinding[])[] = [
  ruleNoProxyAuthz,
  ruleNoDbOutsideDal,
  ruleNoRawMcpRegistration,
  ruleNoDistdirOrServerSecrets,
  ruleNoCookieInUseCache,
  ruleNoAuthHeaderPassthrough,
  ruleNoUnboundedRetry,
];

/** Runs every static rule and returns the merged findings. */
export function runStaticSecurityRules(scan: ProjectScan): SecurityFinding[] {
  return STATIC_RULES.flatMap((rule) => rule(scan));
}
