import { describe, expect, it } from "vitest";
import type { ActionNode, ContextFacts } from "@orionstack/core";
import { evaluateWhenExpr } from "@orionstack/core";
import { eligibleBranches, eligibleActionsForBranch } from "../intents/intent-router";

/**
 * Task 12B STEP 3 — Level-1 branch pruning: `bootstrap` is pruned when
 * `workspace.state === 'existing_app'`; Level-2 actions prune by `when`.
 */

function makeActions(): readonly ActionNode[] {
  const placeholder = async () => ({ ok: true, summary: "" });
  return [
    {
      id: "bootstrap.init_project",
      branch: "bootstrap",
      description: "scaffold an empty workspace",
      when: { eq: ["workspace.state", "empty"] },
      execute: placeholder,
    },
    {
      id: "surface_create.ui_page",
      branch: "surface_create",
      description: "create a UI page surface",
      when: { neq: ["workspace.state", "empty"] },
      execute: placeholder,
    },
    {
      id: "surgical_modify.insert_at_slot",
      branch: "surgical_modify",
      description: "insert into an AST slot",
      when: { gt: ["graph.slotCount", 0] },
      execute: placeholder,
    },
  ];
}

const EXISTING_APP: ContextFacts = {
  "workspace.state": "existing_app",
  "graph.slotCount": 3,
};

describe("evaluateWhenExpr + intent-router pruning (Task 12B STEP 3)", () => {
  it("the recursive when AST evaluates all/any/not/eq/in/gt/exists", () => {
    const facts: ContextFacts = { "ui.hasShadcn": true, tags: ["a", "b"], n: 5 };
    expect(evaluateWhenExpr({ exists: "ui.hasShadcn" }, facts)).toBe(true);
    expect(evaluateWhenExpr({ exists: "missing" }, facts)).toBe(false);
    expect(evaluateWhenExpr({ eq: ["ui.hasShadcn", true] }, facts)).toBe(true);
    expect(evaluateWhenExpr({ neq: ["ui.hasShadcn", false] }, facts)).toBe(true);
    expect(evaluateWhenExpr({ in: ["tags", ["b"]] }, facts)).toBe(true);
    expect(evaluateWhenExpr({ in: ["tags", ["z"]] }, facts)).toBe(false);
    expect(evaluateWhenExpr({ gt: ["n", 4] }, facts)).toBe(true);
    expect(evaluateWhenExpr({ gt: ["n", 5] }, facts)).toBe(false);
    expect(
      evaluateWhenExpr(
        { all: [{ exists: "ui.hasShadcn" }, { any: [{ eq: ["n", 6] }, { gt: ["n", 4] }] }] },
        facts,
      ),
    ).toBe(true);
    expect(evaluateWhenExpr({ not: { exists: "ui.hasShadcn" } }, facts)).toBe(false);
  });

  it("Level 1 prunes bootstrap when workspace.state is existing_app", () => {
    const branches = eligibleBranches(makeActions(), EXISTING_APP);
    expect(branches).not.toContain("bootstrap");
    expect(branches).toContain("surface_create");
    expect(branches).toContain("surgical_modify");
  });

  it("Level 2 keeps only when-eligible actions inside the winning branch", () => {
    const actions = makeActions();
    expect(eligibleActionsForBranch(actions, "bootstrap", EXISTING_APP)).toEqual([]);
    const surgical = eligibleActionsForBranch(actions, "surgical_modify", EXISTING_APP);
    expect(surgical.map((a) => a.id)).toEqual(["surgical_modify.insert_at_slot"]);
    // Zero slots -> surgical prunes out entirely.
    expect(
      eligibleActionsForBranch(actions, "surgical_modify", {
        "workspace.state": "existing_app",
        "graph.slotCount": 0,
      }),
    ).toEqual([]);
  });
});
