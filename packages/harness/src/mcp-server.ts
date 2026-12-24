import { runOrionCheck } from "@orionstack/security";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  buildUnifiedOptionRegistry,
  createOptionSearch,
  serializeForAiSdkDecide,
  serializeForGoogleDecisions,
  type AiSdkQuestion,
  type GoogleQuestion,
} from "@orionstack/adapters";

/**
 * `orion mcp` — a stdio Model Context Protocol server exposing Orion's
 * v3 discovery and verification surfaces as tools.
 *
 * Every tool is offline-deterministic (NO LLM calls anywhere on this
 * surface; the Decision Loop arrives in Task 10B behind the same transport).
 * `stdout` carries ONLY MCP JSON-RPC frames — all diagnostics belong on
 * stderr — because the transport multiplexes nothing else.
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

/** The four deterministic v3 MCP tools (stable ids, ordered registration). */
export const MCP_TOOL_IDS = [
  "orion_search_options",
  "orion_schema_option",
  "orion_inspect",
  "orion_check",
] as const;

/**
 * Builds the Orion MCP server with the four deterministic tools registered.
 * Returns the `McpServer` so callers can attach `InMemoryTransport` (tests)
 * or `StdioServerTransport` (the `orion mcp` binary).
 */
export function createOrionMcpServer(options: OrionMcpServerOptions): { server: McpServer } {
  const { cwd } = options;
  const version = options.version ?? "0.1.0";
  const server = new McpServer({ name: "orion", version });

  server.registerTool(
    "orion_search_options",
    {
      description:
        "Ranked offline search over the unified option registry reflected from the installed libraries (shadcn, Tailwind v4, TanStack, Next.js). Call before guessing any flag.",
      inputSchema: {
        limit: z.number().int().min(1).max(20).optional().describe("Maximum results (default 5)"),
        query: z.string().min(1).describe("Natural-language query, e.g. 'button variant'"),
      },
    },
    async (args) => {
      return guarded(async () => {
        const snapshot = await buildUnifiedOptionRegistry({ projectRoot: cwd });
        const { search } = createOptionSearch(snapshot.options);
        const hits = search(args.query, args.limit ?? 5);
        return textResult({
          libraries: snapshot.libraries,
          query: args.query,
          totalOptions: snapshot.options.length,
          hits: hits.map((hit) => ({
            category: hit.category,
            instructions: hit.instructions,
            key: hit.key,
            library: hit.library,
            score: hit.score,
          })),
        });
      })();
    },
  );

  server.registerTool(
    "orion_schema_option",
    {
      description:
        "Exact Google Decisions API + AI SDK decide question schema for one option key (from orion_search_options).",
      inputSchema: { optionKey: z.string().min(1).describe("Option key, e.g. 'shadcn__radius'") },
    },
    async (args) => {
      return guarded(async () => {
        const snapshot = await buildUnifiedOptionRegistry({ projectRoot: cwd });
        const option = snapshot.options.find((entry) => entry.key === args.optionKey);
        if (option === undefined) {
          return textResult(
            {
              error: `Unknown option key "${args.optionKey}".`,
              hint: "Call orion_search_options first.",
            },
            true,
          );
        }
        const google: GoogleQuestion = serializeForGoogleDecisions(option);
        const aiSdk: AiSdkQuestion = serializeForAiSdkDecide(option);
        return textResult({
          aiSdk,
          defaultValue: option.defaultValue,
          google,
          key: option.key,
          compilerSupported: option.compilerSupported,
        });
      })();
    },
  );

  server.registerTool(
    "orion_inspect",
    {
      description:
        "Inspect the project at cwd: base-canvas health (components.json, globals.css), source layout, and dependency sanity.",
      inputSchema: {},
    },
    async () => {
      return guarded(async () => {
        const componentsJson = join(cwd, "components.json");
        const globalsCss = join(cwd, "src", "app", "globals.css");
        const srcDir = join(cwd, "src");
        const srcEntries = existsSync(srcDir)
          ? readdirSync(srcDir).filter((entry) => !entry.startsWith("."))
          : [];
        let packageJson: Record<string, unknown> | null = null;
        const packageJsonPath = join(cwd, "package.json");
        if (existsSync(packageJsonPath)) {
          try {
            packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<
              string,
              unknown
            >;
          } catch {
            packageJson = null;
          }
        }
        const dependencies = (packageJson?.["dependencies"] ?? {}) as Record<string, string>;
        return textResult({
          baseCanvas: {
            componentsJson: existsSync(componentsJson),
            globalsCss: existsSync(globalsCss),
            proxyStub: existsSync(join(cwd, "src", "proxy.ts")),
          },
          dependencies: {
            hasOrionRuntime: Object.keys(dependencies).some((name) =>
              name.startsWith("@orionstack/"),
            ),
            names: Object.keys(dependencies).sort(),
          },
          projectRoot: cwd,
          srcEntries,
        });
      })();
    },
  );

  server.registerTool(
    "orion_check",
    {
      description:
        "Run the Orion security + quality gate (static rules, dep audit, oxlint/oxfmt, tsc, optional vitest) and return the full JSON report.",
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
