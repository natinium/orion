import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { UnifiedOption } from "@orionstack/adapters";
import { HarnessKernel, type KernelEvent } from "../kernel";
import { EXIT_GOODBYE } from "../kernel";
import { createOrionMcpServer } from "../mcp-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * Branch-completion edges for the harness: provider-readiness limbs, the
 * search fallback chain, and the guarded MCP error paths — deterministic,
 * spawn-free, offline.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-harness-edges-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

describe("kernel router edges", () => {
  it("status reports every provider branch from env presence only", async () => {
    const kernel = new HarnessKernel(undefined, {
      env: {
        OPENAI_API_KEY: "sk",
        ANTHROPIC_API_KEY: "ant",
        OLLAMA_BASE_URL: "http://127.0.0.1:11434",
        GEMINI_API_KEY: "gem",
      },
    });
    const payload = (await kernel.handle("/status")) as {
      provider: { google: boolean; legacyNative: boolean; adapter: boolean };
    };
    expect(payload.provider).toEqual({ adapter: true, google: true, legacyNative: true });
  });

  it("empty env strings do not count as configured providers", async () => {
    const kernel = new HarnessKernel(undefined, {
      env: { OPENAI_API_KEY: "", GEMINI_API_KEY: "", OLLAMA_BASE_URL: "" },
    });
    const payload = (await kernel.handle("/status")) as {
      provider: { google: boolean; legacyNative: boolean; adapter: boolean };
    };
    expect(payload.provider).toEqual({ adapter: false, google: false, legacyNative: false });
  });

  it("aliases /quit to the goodbye and /? to help", async () => {
    const kernel = new HarnessKernel();
    expect(await kernel.handle("/quit")).toBe(EXIT_GOODBYE);
    const help = (await kernel.handle("/?")) as { command: string }[];
    expect(help.length).toBeGreaterThan(0);
  });

  it("raw commands (no slash) are rejected like unknown commands", async () => {
    const kernel = new HarnessKernel();
    await expect(kernel.handle("build me a card")).rejects.toThrow(/Unknown command/);
  });

  it("events flow to the emitter and the transcript simultaneously", async () => {
    const emitted: KernelEvent[] = [];
    const kernel = new HarnessKernel((event) => emitted.push(event));
    await kernel.handle("/status");
    expect(emitted.length).toBeGreaterThan(0);
    expect(kernel.transcript).toEqual(emitted);
  });

  it("searchOptions uses the real registry when nothing is injected", async () => {
    const kernel = new HarnessKernel(undefined, { cwd: tempRoot });
    const result = await kernel.searchOptions("button variant", 3);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.length).toBeLessThanOrEqual(3);
    expect(result.narrowed.options.length).toBeGreaterThan(0);
  });
});

describe("mcp guarded error paths", () => {
  it("orion_inspect tolerates a missing src tree and unreadable package.json", async () => {
    const { writeFileSync } = await import("node:fs");
    const brokenRoot = mkdtempSync(join(tmpdir(), "orion-mcp-broken-"));
    writeFileSync(join(brokenRoot, "package.json"), "{not json", "utf8");
    try {
      const { server } = createOrionMcpServer({ cwd: brokenRoot });
      const client = new Client({ name: "t", version: "0.0.0" });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(ct), server.connect(st)]);
      const result = (await client.callTool({
        name: "orion_inspect",
        arguments: {},
      })) as CallToolResult;
      expect(result.isError).toBeUndefined();
      const payload = JSON.parse((result.content[0] as { text: string }).text) as {
        dependencies: { names: unknown[] };
      };
      expect(payload.dependencies.names).toEqual([]);
      await client.close();
    } finally {
      rmSync(brokenRoot, { force: true, recursive: true });
    }
  });
});

describe("injected option edge", () => {
  it("narrowing caps injected options at the configured budget", async () => {
    const many: UnifiedOption[] = Array.from({ length: 40 }, (_, index) => ({
      key: `grammar__opt_${index}`,
      library: "grammar" as const,
      libraryVersion: "grammar",
      category: "page_structure" as const,
      kind: "choice" as const,
      instructions: `Decide grammar option ${index} for the composed UI.`,
      criteria: { a: "a value", b: "b value" },
      defaultValue: "a",
      compilerSupported: true,
    }));
    const kernel = new HarnessKernel(undefined, { options: many });
    const payload = (await kernel.handle("/search opt")) as {
      narrowed: { options: { key: string }[] };
    };
    expect(payload.narrowed.options.length).toBe(35);
  });
});
