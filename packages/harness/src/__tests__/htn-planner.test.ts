import { describe, expect, it } from "vitest";
import type { ActionNode } from "@orionstack/core";
import { planActionDag } from "../intents/htn-planner";

/**
 * Task 12B STEP 3 — the HTN precondition planner: empty folders auto-
 * prepend the bootstrap chain; initialized projects with shadcn jump
 * STRAIGHT to the action; cycles throw HTN_CYCLE_DETECTED.
 */

function makeActions(): readonly ActionNode[] {
  const placeholder = async () => ({ ok: true, summary: "routed" });
  return [
    {
      id: "bootstrap.init_project",
      branch: "bootstrap",
      description: "scaffold",
      when: { eq: ["workspace.state", "empty"] },
      execute: placeholder,
    },
    {
      id: "tool_integrate.install_recipe",
      branch: "tool_integrate",
      description: "install",
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholder,
    },
    {
      id: "surface_create.ui_page",
      branch: "surface_create",
      description: "page",
      preconditions: ["workspace.initialized", "ui.hasShadcn"],
      autoSatisfyBy: {
        "workspace.initialized": "bootstrap.init_project",
        "ui.hasShadcn": "tool_integrate.install_recipe",
      },
      execute: placeholder,
    },
    {
      id: "surgical_modify.insert_at_slot",
      branch: "surgical_modify",
      description: "patch",
      preconditions: ["workspace.initialized"],
      autoSatisfyBy: { "workspace.initialized": "bootstrap.init_project" },
      execute: placeholder,
    },
  ];
}

const EMPTY_FACTS = {
  "workspace.state": "empty",
  "workspace.initialized": false,
  "ui.hasShadcn": false,
} as const;

const EXISTING_SHADCN_FACTS = {
  "workspace.state": "existing_app",
  "workspace.initialized": true,
  "ui.hasShadcn": true,
  "graph.slotCount": 4,
} as const;

describe("planActionDag (Task 12B STEP 3)", () => {
  it("an EMPTY folder auto-prepends the full bootstrap chain", () => {
    const actions = makeActions();
    const chosen = actions.find((a) => a.id === "surface_create.ui_page") as ActionNode;
    const { plan, satisfied } = planActionDag({ chosen, actions, facts: { ...EMPTY_FACTS } });
    expect(plan.map((node) => node.id)).toEqual([
      "bootstrap.init_project",
      "tool_integrate.install_recipe",
      "surface_create.ui_page",
    ]);
    expect(satisfied).toEqual([]);
  });

  it("an initialized project with shadcn emits a 1-STEP DIRECT plan", () => {
    const actions = makeActions();
    const chosen = actions.find((a) => a.id === "surface_create.ui_page") as ActionNode;
    const { plan, satisfied } = planActionDag({
      chosen,
      actions,
      facts: { ...EXISTING_SHADCN_FACTS },
    });
    expect(plan.map((node) => node.id)).toEqual(["surface_create.ui_page"]);
    expect(satisfied).toEqual(["workspace.initialized", "ui.hasShadcn"]);
  });

  it("an existing repo jumps straight to surgical insert (no init, no shadcn step)", () => {
    const actions = makeActions();
    const chosen = actions.find((a) => a.id === "surgical_modify.insert_at_slot") as ActionNode;
    const { plan } = planActionDag({ chosen, actions, facts: { ...EXISTING_SHADCN_FACTS } });
    expect(plan.map((node) => node.id)).toEqual(["surgical_modify.insert_at_slot"]);
  });

  it("cycles throw HTN_CYCLE_DETECTED", () => {
    const cyclic: ActionNode[] = [
      {
        id: "a",
        branch: "bootstrap",
        description: "a",
        preconditions: ["b.done"],
        autoSatisfyBy: { "b.done": "b" },
        execute: async () => ({ ok: true, summary: "" }),
      },
      {
        id: "b",
        branch: "bootstrap",
        description: "b",
        preconditions: ["a.done"],
        autoSatisfyBy: { "a.done": "a" },
        execute: async () => ({ ok: true, summary: "" }),
      },
    ];
    const chosen = cyclic[0] as ActionNode;
    expect(() => planActionDag({ chosen, actions: cyclic, facts: {} })).toThrowError(/cyclic/);
  });

  it("an unmet precondition with NO satisfier throws PRECONDITION_UNSATISFIED", () => {
    const actions = makeActions().filter((a) => a.id !== "bootstrap.init_project");
    const chosen = actions.find((a) => a.id === "surface_create.ui_page") as ActionNode;
    expect(() => planActionDag({ chosen, actions, facts: { ...EMPTY_FACTS } })).toThrowError(
      /unmet/,
    );
  });
});
