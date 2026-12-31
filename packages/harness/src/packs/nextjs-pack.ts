import type {
  ActionExecutionContext,
  ActionExecutionResult,
  ActionNode,
  ContextFacts,
  OrionExtensionPack,
} from "@orionstack/core";
import { buildProjectGraph, type ProjectGraphResult } from "@orionstack/graph";

/**
 * Task 12B STEP 3 — the BUILT-IN Next.js/shadcn/Tailwind extension pack.
 * ALL framework specifics live HERE (core never learns what a shadcn is):
 * the fact extractor maps @orionstack/graph perception into ContextFacts,
 * and the 8 core ActionNodes cover the 7 intent branches.
 */

/** Maps graph perception into flat ContextFacts. */
export const nextjsFactExtractor = {
  id: "nextjs.facts",
  extract: async (projectRoot: string, graphData?: unknown): Promise<ContextFacts> => {
    const graph: ProjectGraphResult =
      graphData !== undefined
        ? (graphData as ProjectGraphResult)
        : buildProjectGraph(projectRoot, { save: false });
    const conventions = graph.conventions;
    const hasPackageJson = graph.stats.totalFiles > 0;
    const isEmpty = !hasPackageJson && graph.routes.length === 0;
    return {
      "workspace.state": isEmpty ? "empty" : "existing_app",
      "workspace.initialized": !isEmpty,
      "project.framework": conventions.isNext ? "next" : "other",
      "project.router": conventions.router,
      "project.appDir": conventions.appDir ?? "",
      "project.pm": conventions.packageManager,
      "project.alias": conventions.alias,
      "project.srcDir": conventions.srcDir,
      "ui.tailwind": conventions.tailwind,
      "ui.hasShadcn": conventions.hasShadcn,
      "ui.primitiveCount": conventions.existingUiComponents.length,
      "graph.slotCount": graph.insertionSlots.length,
      "graph.routeCount": graph.routes.length,
    } as ContextFacts;
  },
};

/** The 8 core actions (bootstrap → runtime_ops). */
function buildActions(): readonly ActionNode[] {
  const placeholderExecute = async (
    ctx: ActionExecutionContext,
  ): Promise<ActionExecutionResult> => ({
    ok: true,
    summary: `${ctx.intent} — routed (worker execution runs through the orchestrator)`,
  });
  return [
    {
      id: "bootstrap.init_project",
      branch: "bootstrap",
      description: "Scaffold a brand-new project into the empty workspace (orion init).",
      when: { eq: ["workspace.state", "empty"] },
      preconditions: [],
      execute: placeholderExecute,
    },
    {
      id: "tool_integrate.install_recipe",
      branch: "tool_integrate",
      description: "Integrate a tool/UI kit into the project (e.g. install shadcn primitives).",
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholderExecute,
    },
    {
      id: "surface_create.ui_page",
      branch: "surface_create",
      description: "Create a new UI page/workspace surface (multi-page --route aware).",
      when: { exists: "project.framework" },
      preconditions: ["workspace.initialized", "ui.hasShadcn"],
      autoSatisfyBy: {
        "workspace.initialized": "bootstrap.init_project",
        "ui.hasShadcn": "tool_integrate.install_recipe",
      },
      execute: placeholderExecute,
    },
    {
      id: "surgical_modify.restyle_theme",
      branch: "surgical_modify",
      description: "Restyle the existing theme (CSS custom properties only, zero TSX edits).",
      when: { eq: ["ui.hasShadcn", true] },
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholderExecute,
    },
    {
      id: "surgical_modify.insert_at_slot",
      branch: "surgical_modify",
      description:
        "Insert a component/item into a discovered AST slot (surgical, zero overwrites).",
      when: { gt: ["graph.slotCount", 0] },
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholderExecute,
    },
    {
      id: "logic_refactor.slot_handoff",
      branch: "logic_refactor",
      description: "Hand bespoke logic to the dual-slot skeleton for master-agent fill (Path B).",
      when: { exists: "project.framework" },
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholderExecute,
    },
    {
      id: "quality_verify.run_checks",
      branch: "quality_verify",
      description: "Run the repo's own verification battery (lint/typecheck/tests).",
      when: { exists: "workspace.initialized" },
      preconditions: [],
      execute: placeholderExecute,
    },
    {
      id: "runtime_ops.dev_server",
      branch: "runtime_ops",
      description: "Start/stop/status the live dev server (silent cross-OS detached boot).",
      preconditions: [],
      execute: placeholderExecute,
    },
  ];
}

/** The built-in pack instance. */
export const nextjsPack: OrionExtensionPack = {
  id: "orion-nextjs",
  version: "1.0.0",
  factExtractors: [nextjsFactExtractor],
  recipes: ["nextjs-app", "shadcn", "oxc-quality", "vitest", "orion-agent-docs"],
  workers: ["env-preflight", "tool-setup", "style-theme", "ui-tree", "verify-gate"],
  actions: buildActions(),
};
