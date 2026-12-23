import { OrionBlueprintSchema } from "@orionstack/core";
import type { OrionBlueprint } from "@orionstack/core";
import { getCapabilitySchema, searchCapabilities } from "@orionstack/registry";
import { compileFeature, compileUiCard, compileUiTable, runSync } from "@orionstack/compiler";
import { runOrionCheck, verifyMcpLockIntegrity } from "@orionstack/security";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * `orion mcp` — a stdio Model Context Protocol server exposing Orion's
 * deterministic compiler and security surfaces as tools.
 *
 * Every tool is offline-deterministic (NO LLM calls anywhere on this
 * surface). `stdout` carries ONLY MCP JSON-RPC frames — all diagnostics
 * belong on stderr — because the transport multiplexes nothing else.
 */

/** Factory options for the Orion MCP server. */
export interface OrionMcpServerOptions {
  /** Absolute project root tools operate on. */
  readonly cwd: string;
  /** Override the advertised server version (defaults to the release). */
  readonly version?: string;
}

/** Wraps a handler result as a single JSON text content block. */
function textResult(
  payload: unknown,
  isError = false,
): {
  content: { type: "text"; text: string }[];
  isError?: boolean;
} {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

/** Normalizes thrown errors (including OrionError) into tool payloads. */
function errorPayload(error: unknown): Record<string, unknown> {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : undefined;
  return code === undefined ? { error: message } : { error: message, code };
}

/** Wraps a tool handler so thrown errors become structured `isError` results. */
function guarded(
  handler: () => Promise<ReturnType<typeof textResult>>,
): () => Promise<ReturnType<typeof textResult>> {
  return async () => {
    try {
      return await handler();
    } catch (error) {
      return textResult(errorPayload(error), true);
    }
  };
}

/** Reads `orion.json` defensively (returns null when absent/unparseable). */
function readManifest(projectRoot: string): Record<string, unknown> | null {
  const manifestPath = join(projectRoot, "orion.json");
  if (!existsSync(manifestPath)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Builds the Orion MCP server with the six deterministic tools registered.
 * Returns the `McpServer` so callers can attach `InMemoryTransport` (tests)
 * or `StdioServerTransport` (the `orion mcp` binary).
 */
export function createOrionMcpServer(options: OrionMcpServerOptions): { server: McpServer } {
  const { cwd } = options;
  const version = options.version ?? "0.1.0";
  const server = new McpServer({ name: "orion", version });

  server.registerTool(
    "orion_search",
    {
      description:
        "Ranked offline search over the closed Orion capability registry (feature.crud, ui.table, ui.card). Call before guessing flags.",
      inputSchema: {
        limit: z.number().int().min(1).max(20).optional().describe("Maximum results (default 5)"),
        query: z.string().min(1).describe("Natural-language query, e.g. 'paginated table'"),
      },
    },
    async (args) => {
      return guarded(async () => {
        const results = searchCapabilities(args.query, args.limit ?? 5);
        return textResult({ capabilities: results, query: args.query });
      })();
    },
  );

  server.registerTool(
    "orion_schema",
    {
      description: "Exact JSON Schema input contract for one capability id (from orion_search).",
      inputSchema: { capabilityId: z.string().min(1).describe("Capability id, e.g. 'ui.table'") },
    },
    async (args) => {
      return guarded(async () => {
        const schema = getCapabilitySchema(
          args.capabilityId as Parameters<typeof getCapabilitySchema>[0],
        );
        return textResult(schema);
      })();
    },
  );

  server.registerTool(
    "orion_inspect",
    {
      description:
        "Inspect the Orion project at cwd: manifest, config, generated features, and MCP lockfile integrity.",
      inputSchema: {},
    },
    async () => {
      return guarded(async () => {
        const featuresDir = join(cwd, "src", "features");
        const features = existsSync(featuresDir)
          ? readdirSync(featuresDir).filter((entry) => !entry.startsWith("."))
          : [];
        const lock = await verifyMcpLockIntegrity(cwd);
        return textResult({
          configPresent: existsSync(join(cwd, "orion.config.ts")),
          features,
          mcpLock: {
            findings: lock.findings,
            present: existsSync(join(cwd, ".orion", "mcp-lock.json")),
            toolCount: lock.toolCount,
          },
          manifest: readManifest(cwd),
          projectRoot: cwd,
        });
      })();
    },
  );

  server.registerTool(
    "orion_compile_blueprint",
    {
      description:
        "Compile one strictly-validated Orion blueprint (feature.crud | ui.table | ui.card) deterministically — no LLM involved. Defaults to dryRun; pass dryRun=false to write (pair with overwrite=true to replace conflicting user files).",
      inputSchema: {
        blueprint: OrionBlueprintSchema.describe("The Orion blueprint (discriminated on `kind`)"),
        dryRun: z.boolean().optional().describe("Preview without writing (default true)"),
        overwrite: z
          .boolean()
          .optional()
          .describe("Overwrite conflicting user-owned files (default false)"),
      },
    },
    async (args) => {
      return guarded(async () => {
        const blueprint: OrionBlueprint = args.blueprint;
        const dryRun = args.dryRun ?? true;
        const options = {
          isTTY: false,
          overwrite: args.overwrite === true,
          projectRoot: cwd,
          ...(dryRun ? { dryRun: true } : {}),
        };
        const result =
          blueprint.kind === "feature.crud"
            ? await compileFeature({ blueprint, ...options })
            : blueprint.kind === "ui.table"
              ? await compileUiTable({ blueprint, ...options })
              : await compileUiCard({ blueprint, ...options });
        return textResult({
          blueprint: { kind: blueprint.kind, name: blueprint.name },
          dryRun: result.flush.dryRun,
          files: result.files,
          flush: { conflicts: result.flush.conflicts.length, written: result.flush.written.length },
        });
      })();
    },
  );

  server.registerTool(
    "orion_sync",
    {
      description:
        "Regenerate .orion registries, repin the MCP lockfile, and diff the drizzle schema snapshot (machine-owned files only).",
      inputSchema: {
        dryRun: z.boolean().optional().describe("Preview without writing (default false)"),
      },
    },
    async (args) => {
      return guarded(async () => {
        const result = await runSync({
          isTTY: false,
          machineOwnedUpdate: true,
          projectRoot: cwd,
          ...(args.dryRun === true ? { dryRun: true } : {}),
        });
        return textResult({
          features: result.features,
          tools: result.tools,
          unsafeChanges: result.unsafeChanges,
          warnings: result.warnings,
        });
      })();
    },
  );

  server.registerTool(
    "orion_check",
    {
      description:
        "Run the Orion security + quality gate (7 static rules, dep audit, MCP lock integrity, oxlint/oxfmt, tsc, optional vitest) and return the full JSON report.",
      inputSchema: {
        skipTests: z.boolean().optional().describe("Skip the vitest stage (default false)"),
      },
    },
    async (args) => {
      return guarded(async () => {
        const report = await runOrionCheck({
          projectRoot: cwd,
          skipTests: args.skipTests === true,
        });
        return textResult({ report, exitCode: report.exitCode }, !report.ok);
      })();
    },
  );

  return { server };
}

/**
 * Starts the Orion MCP server over stdio: stdout carries only MCP JSON-RPC
 * frames; diagnostics stay on stderr. Resolves once the transport connects;
 * the process stays alive until the client disconnects.
 */
export async function startOrionMcpStdio(options: OrionMcpServerOptions): Promise<McpServer> {
  const { server } = createOrionMcpServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}
