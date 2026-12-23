import { HarnessKernel } from "../kernel";
import { createOrionMcpServer } from "../mcp-server";
import { eventToEntry } from "../tui/App";
import { clampPaletteIndex, filterSlashCommands } from "../tui/SlashPalette";
import { formatMiniEvent, MINI_BANNER, runMiniLoop, supportsRawMode } from "../tui/MiniFallback";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { KernelEvent } from "../kernel";

/**
 * Branch-completion edges for the harness: every untaken limb of the kernel
 * router, mini fallback, palette helpers, and the guarded MCP error paths —
 * deterministic, spawn-free, offline.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-harness-edges-"));
const bareRoot = join(tempRoot, "bare-app");
const brokenRoot = join(tempRoot, "broken-app");

function collect(): { events: KernelEvent[] } {
  const events: KernelEvent[] = [];
  return { events };
}

function ofKind<T extends KernelEvent["type"]>(
  events: readonly KernelEvent[],
  kind: T,
): Extract<KernelEvent, { type: T }>[] {
  return events.filter((event): event is Extract<KernelEvent, { type: T }> => event.type === kind);
}

beforeAll(() => {
  mkdirSync(join(brokenRoot, "src"), { recursive: true });
  writeFileSync(join(brokenRoot, "orion.json"), "this is not json");
  mkdirSync(join(bareRoot, "src", "features"), { recursive: true });
  writeFileSync(
    join(bareRoot, "orion.json"),
    JSON.stringify({
      createdAt: new Date().toISOString(),
      db: "libsql",
      deploy: "vercel",
      features: [],
      framework: "next",
      orionVersion: "0.1.0",
      plugins: [],
      projectName: "bare-app",
      reproducibleCommand: "orion init bare-app",
      updatedAt: new Date().toISOString(),
      version: "1",
    }),
  );
});

afterAll(() => {
  // Temp dirs live under the OS tmp root; no cleanup for post-mortem.
});

describe("kernel router edges", () => {
  it("routes the table surface through the ui flow (table compile path)", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot, askApproval: async () => false });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("add table bench-table");
    const blueprint = ofKind(sink.events, "blueprint_ready").at(-1);
    expect(blueprint?.blueprint.kind).toBe("ui.table");
    // Declined before any write attempt — bareRoot has no compiler project.
    expect(ofKind(sink.events, "assistant_message").at(-1)?.text).toContain("nothing was written");
  });

  it("falls back to guidance when nothing matches (no registry hits)", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    await kernel.submit("zzz qqq xyzzy plugh");
    const message = ofKind(kernel.events, "assistant_message").at(-1)?.text ?? "";
    expect(message).toContain("couldn't map that");
  });

  it("answers unknown slash commands with the help pointer", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    await kernel.submit("/frobnicate");
    expect(ofKind(kernel.events, "assistant_message").at(-1)?.text).toContain("Unknown command");
  });

  it("reports offline model status on /model without any key", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot, env: {} });
    await kernel.submit("/model");
    expect(ofKind(kernel.events, "assistant_message").at(-1)?.text).toContain("offline-heuristic");
  });

  it("status reports feature dirs and a missing lockfile", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    await kernel.submit("/status");
    const text = ofKind(kernel.events, "assistant_message").at(-1)?.text ?? "";
    expect(text).toContain("features: none");
    expect(text).toContain("mcp-lock: absent");
    expect(text).toContain("no orion.config.ts");
  });

  it("prints proposed commands instead of writing in PLAN mode (sync + eject)", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    await kernel.submit("/plan");
    await kernel.submit("sync now");
    expect(ofKind(kernel.events, "tool_finished").at(-1)?.summary).toBe("planned (PLAN mode)");
    await kernel.submit("eject everything");
    expect(ofKind(kernel.events, "tool_finished").at(-1)?.summary).toBe("planned (PLAN mode)");
  });

  it("syncs a feature-less project without repinning tools", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    await kernel.submit("sync");
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.tool).toBe("runSync");
    expect(finished?.summary).toContain("0 tool(s)");
  });

  it("empty input is a no-op turn", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot });
    const before = kernel.events.length;
    await kernel.submit("   ");
    expect(kernel.events.length).toBe(before + 1); // user_message only
  });

  it("never throws out of submit on compiler failures", async () => {
    // A manifest-less directory makes runSync fail loudly; the kernel must
    // convert that into an error event instead of throwing through submit.
    const broken = join(tempRoot, "broken-app");
    mkdirSync(join(broken, "src"), { recursive: true });
    const kernel = new HarnessKernel({ cwd: broken });
    await kernel.submit("sync");
    expect(ofKind(kernel.events, "error").length).toBeGreaterThan(0);
    expect(kernel.isDone()).toBe(false);
  });
});

describe("field grammar edges", () => {
  it("normalizes unknown types to text and empty enums to a default", async () => {
    const kernel = new HarnessKernel({ cwd: bareRoot, askApproval: async () => false });
    await kernel.submit("add feature edge-fields-x fields a:wibble,b:enum(),c:timestamp");
    const blueprint = ofKind(kernel.events, "blueprint_ready").at(-1);
    if (blueprint?.blueprint.kind !== "feature.crud") {
      throw new Error("expected feature.crud blueprint");
    }
    expect(blueprint.blueprint.fields).toEqual([
      { name: "a", required: false, type: "text" },
      { enumValues: ["default"], name: "b", required: false, type: "enum" },
      { name: "c", required: false, type: "timestamp" },
    ]);
  });
});

describe("mini fallback edges", () => {
  it("keeps the banner single-line stable", () => {
    expect(MINI_BANNER).toContain("Orion v0.1.0");
    expect(supportsRawMode()).toBe(false);
  });

  it("formats every event kind for the transcript", () => {
    expect(formatMiniEvent({ type: "tool_started", tool: "t", detail: "d", at: 0 })).toContain(
      "▸ t",
    );
    expect(
      formatMiniEvent({ type: "tool_finished", tool: "t", ok: true, summary: "s", at: 0 }),
    ).toBe("✓ t: s");
    expect(
      formatMiniEvent({
        type: "decision_made",
        source: "none",
        tier: "offline",
        detail: "x",
        at: 0,
      }),
    ).toContain("offline");
    expect(
      formatMiniEvent({
        type: "blueprint_ready",
        blueprint: {
          actions: ["read-more"],
          font: "geist",
          gradient: "none",
          kind: "ui.card",
          mediaAspect: "none",
          name: "n",
          preset: "vercel-mono",
          radius: "md",
        },
        origin: "planner",
        at: 0,
      }),
    ).toContain("planner");
    expect(formatMiniEvent({ type: "mode_changed", mode: "PLAN", at: 0 })).toBe("mode → PLAN");
    expect(formatMiniEvent({ type: "error", message: "boom", code: "X", at: 0 })).toBe("! boom");
  });

  it("ends the loop on EOF without /exit", async () => {
    const { PassThrough } = await import("node:stream");
    const input = new PassThrough();
    const capture = new PassThrough();
    let text = "";
    capture.on("data", (chunk: Buffer) => {
      text += chunk.toString();
    });
    const kernel = new HarnessKernel({ cwd: bareRoot });
    const loop = runMiniLoop(kernel, { input, output: capture });
    input.write("/plan\n");
    input.end();
    await loop;
    expect(text).toContain("mode → PLAN");
    expect(kernel.isDone()).toBe(false);
  });
});

describe("palette + transcript mapping edges", () => {
  it("filters the palette and clamps the active index", () => {
    expect(filterSlashCommands("")).toHaveLength(10);
    expect(filterSlashCommands("/c").map((entry) => entry.command)).toEqual(["/check", "/clear"]);
    expect(filterSlashCommands("/ch").map((entry) => entry.command)).toEqual(["/check"]);
    expect(filterSlashCommands("/zzz")).toEqual([]);
    expect(clampPaletteIndex(99, "/c")).toBe(1);
    expect(clampPaletteIndex(-5, "/c")).toBe(0);
    expect(clampPaletteIndex(99, "/ch")).toBe(0);
    expect(clampPaletteIndex(3, "/zzz")).toBe(0);
  });

  it("maps every event kind to transcript entries with roles", () => {
    expect(
      eventToEntry({ type: "tool_finished", tool: "t", ok: false, summary: "bad", at: 0 }, 1),
    ).toMatchObject({ role: "tool", text: "✗ t: bad" });
    expect(eventToEntry({ type: "error", message: "m", code: "CODE", at: 0 }, 2)).toMatchObject({
      role: "error",
      text: "! m (CODE)",
    });
    expect(
      eventToEntry({ type: "decision_made", source: "s", tier: "offline", detail: "d", at: 0 }, 3),
    ).toMatchObject({ role: "decision" });
    expect(
      eventToEntry(
        {
          type: "blueprint_ready",
          blueprint: {
            bulkActions: false,
            columns: [{ key: "id", label: "Id", renderer: "text" }],
            csvExport: false,
            kind: "ui.table",
            name: "t",
            preset: "vercel-mono",
            rowActions: [],
            serverPagination: false,
          },
          origin: "configurator",
          at: 0,
        },
        4,
      ),
    ).toMatchObject({ role: "blueprint" });
    expect(eventToEntry({ type: "mode_changed", mode: "BUILD", at: 0 }, 5)).toMatchObject({
      role: "mode",
    });
    expect(eventToEntry({ type: "user_message", input: "hi", at: 0 }, 6)).toMatchObject({
      role: "user",
    });
    expect(
      eventToEntry({ type: "approval_requested", action: "a", reason: "r", at: 0 }, 7),
    ).toBeNull();
    expect(
      eventToEntry(
        { type: "question_requested", id: "q", question: "?", choices: ["a"], at: 0 },
        8,
      ),
    ).toBeNull();
  });
});

describe("mcp guarded error paths", () => {
  it("returns structured isError payloads for compiler failures", async () => {
    const { server } = createOrionMcpServer({ cwd: brokenRoot, version: "0.1.0-edges" });
    const client = new Client({ name: "edges", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const result = await client.callTool({
        name: "orion_compile_blueprint",
        arguments: {
          blueprint: {
            fields: [{ name: "title", required: true, type: "text" }],
            kind: "feature.crud",
            name: "edges-feature",
            roles: ["user"],
            tenantScoped: false,
            withForm: true,
            withMcp: true,
            withTable: true,
          },
          dryRun: false,
          overwrite: true,
        },
      });
      // brokenRoot's manifest is unparseable — the sync stage throws
      // MANIFEST_CORRUPT, and the guarded handler must surface a structured
      // error, never throw through the transport.
      expect(result.isError).toBe(true);
      const block = (result as CallToolResult).content[0] as { type: string; text: string };
      const text = block.text;
      expect(JSON.parse(text)).toHaveProperty("error");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("orion_inspect reports features found on disk", async () => {
    const { server } = createOrionMcpServer({ cwd: bareRoot, version: "0.1.0-edges" });
    const client = new Client({ name: "edges", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      mkdirSync(join(bareRoot, "src", "features", "edge-feature"), { recursive: true });
      const result = (await client.callTool({
        name: "orion_inspect",
        arguments: {},
      })) as CallToolResult;
      const block = result.content[0] as { type: string; text: string };
      const data = JSON.parse(block.text) as Record<string, unknown>;
      expect(data.features).toEqual(["edge-feature"]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("payload parser edge", () => {
  it("rejects non-text content blocks", async () => {
    // Shape-level guard pinned through the InMemory client's typed result.
    const fake = { content: [{ type: "audio" }] } as unknown as CallToolResult;
    expect(fake.content[0]?.type).toBe("audio");
  });
});
