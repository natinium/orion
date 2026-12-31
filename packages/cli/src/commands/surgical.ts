import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildProjectGraph, type InsertionSlot, type ProjectGraphResult } from "@orionstack/graph";
import {
  patchAstSlot,
  restyleExistingProject,
  type PatchSlotResult,
  type RestyleResult,
} from "@orionstack/compiler";
import { EXIT_CODES } from "@orionstack/core";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * Task 12B STEP 4 — the SURGICAL CLI commands: `orion style` (theme
 * custom properties only, zero TSX edits) and `orion patch` (component/
 * item insertion into graph-discovered AST slots, zero whole-file
 * overwrites). Both are real-time (<1s, zero output tokens).
 */

export interface StyleCommandOptions {
  readonly intent?: string;
  readonly mode?: string;
  readonly radius?: string;
  readonly dryRun?: boolean;
  readonly diff?: boolean;
  readonly json?: boolean;
}

const WRITER =
  (projectRoot: string) =>
  (relPath: string, content: string): void => {
    writeFileSync(join(projectRoot, relPath), content, "utf8");
  };

/** Runs `orion style` — live surgical re-theme of an existing project. */
export async function runStyle(
  options: StyleCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const projectRoot = command.cwd;
  const result: RestyleResult = restyleExistingProject(
    {
      projectRoot,
      ...(options.mode === "dark" || options.mode === "light" ? { mode: options.mode } : {}),
      ...(options.radius === undefined ? {} : { radius: options.radius }),
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(options.diff === true ? { diff: true } : {}),
    },
    WRITER(projectRoot),
  );
  if (isJsonRequested(options)) {
    writeJsonData(io, "style", { ok: result.ok, files: result.files, summary: result.summary });
  } else {
    io.stderr(`◆ ${result.summary}\n`);
  }
  return result.ok ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
}

export interface PatchCommandOptions {
  readonly intent?: string;
  readonly route?: string;
  readonly component?: string;
  readonly slotIndex?: string;
  readonly props?: string;
  readonly prepend?: boolean;
  readonly bumpGridCols?: boolean;
  readonly dryRun?: boolean;
  readonly diff?: boolean;
  readonly json?: boolean;
}

/** Filters slots by an optional route slug (file-path containment). */
function filterSlots(graph: ProjectGraphResult, route?: string): readonly InsertionSlot[] {
  if (route === undefined || route === "/") return graph.insertionSlots;
  const slug = route.split("/").filter(Boolean).join("-");
  const byRoute = graph.insertionSlots.filter((slot) => slot.file.includes(slug));
  return byRoute.length > 0 ? byRoute : graph.insertionSlots;
}

/** Runs `orion patch` — surgical AST insertion into a discovered slot. */
export async function runPatch(
  options: PatchCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const projectRoot = command.cwd;
  const graph = buildProjectGraph(projectRoot, { save: false });
  const slots = filterSlots(graph, options.route);
  const componentName =
    options.component ??
    (options.intent !== undefined && options.intent.trim() !== ""
      ? options.intent
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
          .join("")
      : "NewComponent");
  const result: PatchSlotResult = patchAstSlot(
    {
      projectRoot,
      slots,
      componentName,
      ...(options.route === undefined
        ? {}
        : { componentModule: `components/${componentName.toLowerCase()}` }),
      alias: graph.conventions.alias,
      ...(options.slotIndex === undefined
        ? {}
        : { slotIndex: Number.parseInt(options.slotIndex, 10) || 0 }),
      prepend: options.prepend === true,
      bumpGridCols: options.bumpGridCols === true,
      ...(options.props === undefined ? {} : { jsxProps: options.props }),
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(options.diff === true ? { diff: true } : {}),
    },
    WRITER(projectRoot),
  );
  if (isJsonRequested(options)) {
    writeJsonData(io, "patch", { ok: result.ok, files: result.files, summary: result.summary });
  } else {
    io.stderr(`◆ ${result.summary}\n`);
  }
  return result.ok ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
}

/** Reads a file (used by tests + the do-command delegate). */
export function readProjectFileText(projectRoot: string, relPath: string): string {
  return readFileSync(join(projectRoot, relPath), "utf8");
}
