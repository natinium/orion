import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildProjectGraph } from "@orionstack/graph";
import { EXIT_CODES } from "@orionstack/core";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * Task 12A STEP 2 — `orion inspect [--save] [--json]`: the ZERO-AI repo
 * perception command. Answers "what does this project actually look like"
 * (package manager, router/appDir, alias, Tailwind major, existing shadcn
 * primitives, routes, components, insertion slots, PageRank-central files)
 * in well under 100ms cold and <10ms warm. Read-only unless `--save`
 * (which persists the `.orion/graph.json` incremental cache).
 */

export interface InspectCommandOptions {
  readonly save?: boolean;
  readonly json?: boolean;
}

/** Reads the APP_ROUTES hrefs from an existing registry file. */
function readRegistryHrefs(registryPath: string): readonly string[] {
  if (!existsSync(registryPath)) return [];
  const source = readFileSync(registryPath, "utf8");
  return [...source.matchAll(/href:\s*"([^"]+)"/g)].map((match) => match[1] ?? "");
}

/** Runs `orion route list` — discovered App Router pages + the shared registry. */
export async function runRouteList(
  options: { readonly json?: boolean },
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const graph = buildProjectGraph(command.cwd, { save: false });
  if (isJsonRequested(options)) {
    writeJsonData(io, "route list", {
      routes: graph.routes.map((route) => ({ href: route.href, file: route.file })),
      registeredRoutes: readRegistryHrefs(
        join(command.cwd, graph.conventions.srcDir ? "src/lib" : "lib", "orion-routes.ts"),
      ),
    });
    return EXIT_CODES.OK;
  }
  io.stderr(
    `◆ routes: ${graph.routes.map((route) => route.href).join(", ") || "none discovered"}
`,
  );
  return EXIT_CODES.OK;
}

export async function runInspect(
  options: InspectCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const projectRoot = command.cwd;
  if (!isJsonRequested(options)) {
    io.stderr("◆ inspecting the project (zero AI tokens)...\n");
  }
  const graph = buildProjectGraph(projectRoot, { save: options.save === true });
  if (isJsonRequested(options)) {
    writeJsonData(io, "inspect", {
      conventions: graph.conventions,
      routes: graph.routes,
      components: graph.components,
      topCentralFiles: graph.topCentralFiles,
      insertionSlots: graph.insertionSlots,
      stats: graph.stats,
    });
  } else {
    const c = graph.conventions;
    io.stderr(`◆ package manager: ${c.packageManager}\n`);
    io.stderr(
      `◆ router: ${c.router}${c.appDir === undefined ? "" : ` (app dir: ${c.appDir})`} · alias: ${c.alias}/* · tailwind: ${c.tailwind}\n`,
    );
    io.stderr(
      `◆ shadcn: ${c.hasShadcn ? `initialized (${c.existingUiComponents.length} primitives on disk)` : "not initialized"}\n`,
    );
    io.stderr(`◆ routes: ${graph.routes.map((route) => route.href).join(", ") || "none"}\n`);
    io.stderr(
      `◆ components: ${
        graph.components
          .map((component) => component.name)
          .slice(0, 12)
          .join(", ") || "none"
      }\n`,
    );
    io.stderr(`◆ insertion slots: ${graph.insertionSlots.length}\n`);
    io.stderr(
      `◆ files: ${graph.stats.totalFiles} (parsed ${graph.stats.parsedFiles}, cached ${graph.stats.cachedHits}) in ${Math.round(graph.stats.durationMs)}ms\n`,
    );
    if (options.save === true) {
      io.stderr("◆ .orion/graph.json saved\n");
    }
  }
  return EXIT_CODES.OK;
}
