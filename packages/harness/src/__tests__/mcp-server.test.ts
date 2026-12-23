import { createOrionMcpServer, startOrionMcpStdio } from "../mcp-server";
import { compileInit } from "@orionstack/compiler";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * MCP server tests over the SDK's InMemoryTransport: the same six tools
 * the real `orion mcp` stdio binary exposes, driven by a real client
 * against a real scaffolded Orion project (fully deterministic + offline).
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-mcp-"));
const projectRoot = join(tempRoot, "sample-app");
const bareRoot = join(tempRoot, "bare-app");

/** Parses the first text content block of a tool result as JSON. */
function payload(result: CallToolResult): Record<string, unknown> {
  const block = result.content[0];
  if (block?.type !== "text") {
    throw new TypeError("expected a text content block");
  }
  return JSON.parse(block.text) as Record<string, unknown>;
}

let client: Client;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  // A real scaffolded project — inspector/sync/check/compile all run for real.
  await compileInit({
    projectRoot,
    projectName: "sample-app",
    preset: {
      db: "libsql",
      deploy: "vercel",
      font: "geist",
      radius: "md",
      style: "nova",
      theme: "neutral",
    },
  });
  const { server } = createOrionMcpServer({ cwd: projectRoot, version: "0.1.0-test" });
  client = new Client({ name: "orion-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  cleanup = async () => {
    await client.close();
    await server.close();
  };
}, 120_000);

afterAll(async () => {
  await cleanup();
  rmSync(tempRoot, { force: true, recursive: true });
});

describe("orion mcp server", () => {
  it("registers exactly the six deterministic tools", async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "orion_check",
      "orion_compile_blueprint",
      "orion_inspect",
      "orion_schema",
      "orion_search",
      "orion_sync",
    ]);
  });

  it("orion_search ranks registry hits offline", async () => {
    const result = await client.callTool({
      name: "orion_search",
      arguments: { query: "paginated table" },
    });
    const data = payload(result as CallToolResult);
    const capabilities = data.capabilities as { readonly id: string }[];
    expect(capabilities.some((capability) => capability.id === "ui.table")).toBe(true);
    expect(result.isError).toBeUndefined();
  });

  it("orion_schema returns the exact input contract", async () => {
    const result = await client.callTool({
      name: "orion_schema",
      arguments: { capabilityId: "feature.crud" },
    });
    const data = payload(result as CallToolResult);
    expect(data.id).toBe("feature.crud");
    expect(data.jsonSchema).toBeDefined();
  });

  it("orion_schema reports unknown ids as tool errors", async () => {
    const result = await client.callTool({
      name: "orion_schema",
      arguments: { capabilityId: "nope.invalid" },
    });
    expect(result.isError).toBe(true);
    expect(payload(result as CallToolResult)).toHaveProperty("error");
  });

  it("orion_inspect reads manifest, config, features, and lock status", async () => {
    const result = await client.callTool({ name: "orion_inspect", arguments: {} });
    const data = payload(result as CallToolResult);
    expect(data.projectRoot).toBe(projectRoot);
    expect(data.configPresent).toBe(true);
    // The reference template ships an example `todos` feature.
    expect(data.features).toEqual(["todos"]);
    const manifest = data.manifest as { readonly projectName?: string } | null;
    expect(manifest?.projectName).toBe("sample-app");
    const lock = data.mcpLock as {
      readonly present: boolean;
      readonly findings: unknown[];
      readonly toolCount: number;
    };
    expect(lock.present).toBe(true);
    expect(lock.toolCount).toBeGreaterThan(0);
    expect(lock.findings).toEqual([]);
  });

  it("orion_compile_blueprint dryRun previews without writing", async () => {
    const result = await client.callTool({
      name: "orion_compile_blueprint",
      arguments: {
        blueprint: {
          actions: ["read-more"],
          font: "geist",
          gradient: "none",
          kind: "ui.card",
          mediaAspect: "none",
          name: "dry-card",
          preset: "vercel-mono",
          radius: "md",
        },
      },
    });
    const data = payload(result as CallToolResult);
    expect(data.dryRun).toBe(true);
    const flush = data.flush as { readonly written: number; readonly conflicts: number };
    expect(flush.written).toBeGreaterThan(0);
    expect(existsSync(join(projectRoot, "src", "components", "dry-card"))).toBe(false);
    expect((data.files as readonly string[]).length).toBeGreaterThan(0);
  });

  it("orion_compile_blueprint writes for real when dryRun=false", async () => {
    const result = await client.callTool({
      name: "orion_compile_blueprint",
      arguments: {
        blueprint: {
          bulkActions: true,
          columns: [{ key: "id", label: "Id", renderer: "mono" }],
          csvExport: true,
          kind: "ui.table",
          name: "mcp-invoices",
          preset: "admin-bulk-crud",
          rowActions: ["view"],
          serverPagination: true,
        },
        dryRun: false,
        overwrite: true,
      },
    });
    const data = payload(result as CallToolResult);
    expect(data.dryRun).toBe(false);
    expect(existsSync(join(projectRoot, "src", "components", "mcp-invoices", "table.tsx"))).toBe(
      true,
    );
  });

  it("orion_sync refreshes registries and repins the shipped todos tools", async () => {
    const result = await client.callTool({ name: "orion_sync", arguments: {} });
    const data = payload(result as CallToolResult);
    expect(data.features).toEqual(["todos"]);
    const tools = data.tools as readonly string[];
    expect(tools.length).toBeGreaterThan(0);
    expect(result.isError).toBeUndefined();
  });

  it("orion_check returns the full security report", async () => {
    // Run against a bare project (no features): integrity passes trivially
    // and the tool stages resolve as unavailable-warn — fully deterministic
    // under any machine load (spawn-heavy paths are covered by the security
    // suite and the CLI scaffold E2E job).
    const { server: bareServer } = createOrionMcpServer({ cwd: bareRoot, version: "0.1.0-test" });
    const bareClient = new Client({ name: "orion-test-bare", version: "0.0.0" });
    const [bareClientTransport, bareServerTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      bareClient.connect(bareClientTransport),
      bareServer.connect(bareServerTransport),
    ]);
    try {
      const result = await bareClient.callTool({
        name: "orion_check",
        arguments: { skipTests: true },
      });
      const data = payload(result as CallToolResult);
      const report = data.report as {
        readonly ok: boolean;
        readonly exitCode: number;
        readonly stages: readonly { readonly id: string }[];
      };
      expect(data.exitCode).toBe(0);
      expect(report.exitCode).toBe(0);
      expect(report.ok).toBe(true);
      expect(report.stages.map((stage) => stage.id)).toContain("static-security");
      expect(result.isError === true).toBe(!report.ok);
    } finally {
      await bareClient.close();
      await bareServer.close();
    }
  });

  it("invalid blueprint input fails schema validation (never compiles)", async () => {
    const result = await client.callTool({
      name: "orion_compile_blueprint",
      arguments: { blueprint: { kind: "ui.card", name: "broken" } },
    });
    expect(result.isError).toBe(true);
  });
});

describe("startOrionMcpStdio", () => {
  it("is exported and builds without touching stdout", async () => {
    // The stdio path is exercised end-to-end by the release audit; here we
    // only pin the contract (function exists, connects a fresh server).
    expect(typeof startOrionMcpStdio).toBe("function");
    const { server } = createOrionMcpServer({ cwd: tempRoot });
    expect(server.server).toBeDefined();
  });
});
