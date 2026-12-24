import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createOrionMcpServer, MCP_TOOL_IDS } from "../mcp-server";

/**
 * `orion mcp` — the four deterministic v3 tools exercised through a real
 * in-memory MCP transport (client ↔ server), spawn-free and offline.
 */

describe("orion mcp server (v3 tools)", () => {
  let projectRoot = "";
  let client: Client;

  beforeAll(async () => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-mcp-"));
    const { server } = createOrionMcpServer({ cwd: projectRoot });
    client = new Client({ name: "orion-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterAll(async () => {
    await client.close();
    rmSync(projectRoot, { force: true, recursive: true });
  });

  async function callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<CallToolResult> {
    const result = await client.callTool({ name, arguments: args });
    return result as CallToolResult;
  }

  function payloadOf(result: CallToolResult): Record<string, unknown> {
    return JSON.parse((result.content[0] as { type: "text"; text: string }).text) as Record<
      string,
      unknown
    >;
  }

  it("registers exactly the four deterministic v3 tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_IDS].sort());
    expect(MCP_TOOL_IDS).toEqual([
      "orion_search_options",
      "orion_schema_option",
      "orion_inspect",
      "orion_check",
    ]);
  });

  it("orion_search_options ranks real reflected options offline", async () => {
    const result = await callTool("orion_search_options", { query: "button variant" });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.totalOptions).toBeGreaterThan(0);
    const hits = payload.hits as { key: string; library: string }[];
    expect(hits[0]?.key).toBe("shadcn__button_variant");
    expect(payload.libraries).toBeDefined();
  });

  it("orion_schema_option returns exact google + ai-sdk question shapes", async () => {
    const result = await callTool("orion_schema_option", { optionKey: "shadcn__radius" });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result) as {
      google: { key: string; type: string };
      aiSdk: { key: string; type: string; defaultValue: unknown };
      compilerSupported: boolean;
    };
    expect(payload.google.key).toBe("shadcn__radius");
    expect(payload.google.type).toBe("choice");
    expect(payload.aiSdk.type).toBe("choice");
    expect(payload.compilerSupported).toBe(true);
  });

  it("orion_schema_option reports unknown keys as structured tool errors", async () => {
    const result = await callTool("orion_schema_option", { optionKey: "definitely__missing" });
    expect(result.isError).toBe(true);
    const payload = payloadOf(result);
    expect(String(payload.error)).toContain("Unknown option key");
  });

  it("orion_inspect reads the base-canvas health honestly", async () => {
    const result = await callTool("orion_inspect");
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result) as {
      baseCanvas: { componentsJson: boolean; globalsCss: boolean };
      dependencies: { hasOrionRuntime: boolean };
      projectRoot: string;
    };
    expect(payload.projectRoot).toBe(projectRoot);
    expect(payload.baseCanvas.componentsJson).toBe(false);
    expect(payload.baseCanvas.globalsCss).toBe(false);
    expect(payload.dependencies.hasOrionRuntime).toBe(false);
  });

  it("orion_check runs the security gate and returns the report", async () => {
    const result = await callTool("orion_check", { skipTests: true });
    const payload = payloadOf(result) as {
      report: { ok: boolean; stages: { id: string }[] };
      exitCode: number;
    };
    expect(payload.report.ok).toBe(true);
    const stageIds = payload.report.stages.map((stage) => stage.id);
    expect(stageIds).toContain("static-security");
    expect(stageIds).toContain("dep-audit");
  });

  it("invalid input fails schema validation (never reaches a handler)", async () => {
    const result = await callTool("orion_search_options", { query: "", limit: 0 });
    expect(result.isError).toBe(true);
  });
});
