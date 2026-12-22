import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runStaticSecurityRules, scanProject } from "../index";

/**
 * Per-rule unit tests: a CLEAN baseline project must yield zero findings;
 * each rule's vulnerable shape must be caught with its exact ruleId.
 * Fixture trees are materialized into temp dirs (POSIX-safe, CRLF-free).
 */

let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "orion-rules-"));
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

function project(name: string, files: Record<string, string>): string {
  const projectRoot = join(root, name);
  writeAll(projectRoot, files);
  return projectRoot;
}

function writeAll(projectRoot: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(projectRoot, ...relPath.split("/"));
    mkdirSync(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function ids(projectRoot: string): string[] {
  return runStaticSecurityRules(scanProject(projectRoot)).map((finding) => finding.ruleId);
}

describe("static security rules", () => {
  it("clean proxy + app tree yields zero findings", () => {
    const projectRoot = project("clean", {
      "src/proxy.ts": [
        'import { NextResponse, type NextRequest } from "next/server";',
        "export default function proxy(request: NextRequest) {",
        "  const headers = new Headers(request.headers);",
        '  headers.set("x-orion-request-id", crypto.randomUUID());',
        "  return NextResponse.next({ request: { headers } });",
        "}",
      ].join("\n"),
      "src/features/todos/dal.ts": 'export const listTodos = async () => ["row"];',
      "src/features/todos/api.ts":
        'import * as dal from "./dal";\nexport const listTodos = dal.listTodos;',
      "src/features/todos/mcp.ts":
        'import { computeToolDescriptorHash } from "@orionstack/next";\nvoid computeToolDescriptorHash;\nexport function registerTodoTools(): void {}',
      "src/app/todos/page.tsx":
        'import { listTodos } from "@/features/todos/api";\nexport default async function Page() { return <main>{(await listTodos()).length}</main>; }',
    });
    expect(ids(projectRoot)).toEqual([]);
  });

  it("no-proxy-authz: auth imports and session checks in proxy/middleware fail", () => {
    const projectRoot = project("proxy", {
      "src/proxy.ts": [
        'import { NextResponse } from "next/server";',
        'import { auth } from "@/lib/auth";',
        'import { db } from "@/db";',
        'import { better } from "better-auth";',
        "export async function proxy(request: Request) {",
        "  await auth();",
        "  return NextResponse.next();",
        "}",
      ].join("\n"),
      "src/middleware.ts": [
        'import { requireSession } from "@/lib/auth";',
        "export function middleware(request: Request) {",
        "  void requireSession;",
        "}",
      ].join("\n"),
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot));
    expect(findings.map((f) => f.ruleId)).toEqual([
      "orion/no-proxy-authz",
      "orion/no-proxy-authz",
      "orion/no-proxy-authz",
      "orion/no-proxy-authz",
    ]);
    expect(findings.every((f) => f.file === "src/proxy.ts" || f.file === "src/middleware.ts")).toBe(
      true,
    );
    expect(findings.every((f) => f.severity === "error")).toBe(true);
  });

  it("no-db-outside-dal: db/drizzle imports in app/components/api/table/form fail", () => {
    const projectRoot = project("db-outside-dal", {
      "src/app/todos/page.tsx":
        'import { db } from "@/db";\nexport default function P() { return null; }',
      "src/components/ledger-table.tsx":
        'import { count } from "drizzle-orm";\nexport const c = count;',
      "src/features/invoices/api.ts": 'import { db } from "@/db/schema";\nexport const q = db;',
      "src/features/invoices/table.tsx": 'import "drizzle-orm/sqlite-core";\nexport {};',
      "src/features/invoices/form.tsx": 'import { eq } from "drizzle-orm";\nexport const f = eq;',
      "src/lib/summary.ts": 'import { sql } from "drizzle-orm";\nexport const s = sql;',
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot));
    const dbFindings = findings.filter((f) => f.ruleId === "orion/no-db-outside-dal");
    expect(dbFindings).toHaveLength(5);
    expect(dbFindings.map((f) => f.file).sort()).toEqual([
      "src/app/todos/page.tsx",
      "src/components/ledger-table.tsx",
      "src/features/invoices/api.ts",
      "src/features/invoices/form.tsx",
      "src/features/invoices/table.tsx",
    ]);
    // src/lib is NOT a db-outside-dal surface (auth bridge lives there).
    expect(findings.filter((f) => f.file === "src/lib/summary.ts")).toEqual([]);
  });

  it("no-raw-mcp-registration: raw servers outside locked pipeline fail", () => {
    const projectRoot = project("raw-mcp", {
      "src/lib/custom-mcp.ts": [
        'import { McpServer } from "@modelcontextprotocol/server";',
        'const server = new McpServer({ name: "x", version: "0.0.0" });',
        'server.registerTool("raw", {}, async () => ({ content: [] }));',
        "export { server };",
      ].join("\n"),
      "src/app/widget/page.tsx": "export default function W() { return null; }",
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-raw-mcp-registration",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("src/lib/custom-mcp.ts");
    // feature mcp.ts registration IS the locked pipeline — must not flag.
    writeAll(projectRoot, {
      "src/features/todos/mcp.ts": [
        "export function registerTodoTools(server: { registerTool(name: string): void }): void {",
        '  server.registerTool("list_todos");',
        "}",
      ].join("\n"),
    });
    expect(
      runStaticSecurityRules(scanProject(projectRoot)).filter(
        (f) =>
          f.ruleId === "orion/no-raw-mcp-registration" && f.file === "src/features/todos/mcp.ts",
      ),
    ).toHaveLength(0);
  });

  it("no-distdir-or-server-secrets: distDir override and server-file secrets fail", () => {
    const projectRoot = project("distdir-secrets", {
      "next.config.ts": [
        'import type { NextConfig } from "next";',
        "const nextConfig: NextConfig = { distDir: 'build-output' };",
        "export default nextConfig;",
      ].join("\n"),
      "src/features/ledgers/actions.ts": [
        '"use server";',
        "export async function sync(): Promise<void> {",
        "  const token = 'ghp_@GHP_TAIL@';",
        "  void token;",
        "}",
      ]
        .join("\n")
        .replace("@GHP_TAIL@", "0123456789abcdefghijklmnopqrstuvwxyzABCDEF"),
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-distdir-or-server-secrets",
    );
    const distDir = findings.filter((f) => f.file === "next.config.ts");
    const secrets = findings.filter((f) => f.file === "src/features/ledgers/actions.ts");
    expect(distDir).toHaveLength(1);
    expect(secrets.map((f) => f.message)).toContainEqual(
      expect.stringContaining("github-classic-pat"),
    );
  });

  it("no-cookie-in-use-cache: cookies()/headers() inside use cache fails", () => {
    const projectRoot = project("cookie-cache", {
      "src/app/dash/page.tsx": [
        'import { cookies } from "next/headers";',
        "export default async function D() {",
        '  "use cache";',
        "  const store = await cookies();",
        "  return <main>{store.size}</main>;",
        "}",
      ].join("\n"),
      "src/app/ok/page.tsx": [
        'import { cookies } from "next/headers";',
        "export default async function O() {",
        "  const store = await cookies();",
        "  return <main>{store.size}</main>;",
        "}",
      ].join("\n"),
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-cookie-in-use-cache",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("src/app/dash/page.tsx");
    expect(findings[0]?.line).toBe(4);
  });

  it("no-auth-header-passthrough: relaying inbound bearer tokens fails", () => {
    const projectRoot = project("passthrough", {
      "src/app/api/bridge/route.ts": [
        "export async function POST(request: Request): Promise<Response> {",
        '  const authorization = request.headers.get("authorization");',
        '  const upstream = await fetch("https://upstream.example.com/api", {',
        '    headers: { authorization: authorization ?? "" },',
        "  });",
        "  return new Response(upstream.body, { status: upstream.status });",
        "}",
      ].join("\n"),
      "src/app/api/safe/route.ts": [
        "export async function GET(): Promise<Response> {",
        '  return fetch("https://api.example.com/data", {',
        "    headers: { authorization: `Bearer ${process.env.SERVICE_KEY}` },",
        "  });",
        "}",
      ].join("\n"),
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-auth-header-passthrough",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.file).toBe("src/app/api/bridge/route.ts");
  });

  it("no-unbounded-retry: while(true) fetch without bounds fails, bounded passes", () => {
    const projectRoot = project("retry", {
      "src/lib/poller.ts": [
        "export async function poll(endpoint: string): Promise<Response> {",
        "  while (true) {",
        "    const response = await fetch(endpoint);",
        "    if (response.ok) return response;",
        "  }",
        "}",
      ].join("\n"),
      "src/lib/poller-bounded.ts": [
        "export async function pollBounded(endpoint: string): Promise<Response> {",
        "  while (true) {",
        "    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });",
        "    if (response.ok) return response;",
        "  }",
        "}",
      ].join("\n"),
      "src/lib/ai-retry.ts": [
        "export async function decide(prompt: string): Promise<string> {",
        "  while (true) {",
        "    const result = await generateText({ model, prompt });",
        "    if (result.text.length > 0) return result.text;",
        "  }",
        "}",
      ].join("\n"),
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot)).filter(
      (f) => f.ruleId === "orion/no-unbounded-retry",
    );
    expect(findings.map((f) => f.file).sort()).toEqual([
      "src/lib/ai-retry.ts",
      "src/lib/poller.ts",
    ]);
  });

  it("findings carry POSIX paths on every platform", () => {
    const projectRoot = project("posix", {
      "src/proxy.ts": 'import { auth } from "@/lib/auth";\nexport function p() { void auth; }',
    });
    const findings = runStaticSecurityRules(scanProject(projectRoot));
    expect(findings[0]?.file).toBe("src/proxy.ts");
    expect(findings[0]?.file.includes("\\")).toBe(false);
  });
});
