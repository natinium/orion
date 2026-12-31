import type { ActionNode, ContextFacts } from "@orionstack/core";

/**
 * Task 12B STEP 3 — the deterministic HTN PRECONDITION PLANNER (zero AI
 * tokens): starting from the chosen action, recursively resolves missing
 * preconditions through `autoSatisfyBy`, prepending satisfying actions in
 * execution order. An initialized existing project with every
 * precondition already true emits a 1-STEP DIRECT plan.
 */

export interface HtnPlanResult {
  /** The ordered execution plan (satisfiers first, chosen action last). */
  readonly plan: readonly ActionNode[];
  /** Fact keys that were already satisfied (skipped). */
  readonly satisfied: readonly string[];
}

/**
 * Resolves the ordered plan. `registry` maps ActionNode ids to nodes.
 * Cycles throw `HTN_CYCLE_DETECTED`; unresolvable preconditions throw
 * `PRECONDITION_UNSATISFIED` (both typed error codes).
 */
export function planActionDag(options: {
  readonly chosen: ActionNode;
  readonly actions: readonly ActionNode[];
  readonly facts: ContextFacts;
}): HtnPlanResult {
  const registry = new Map<string, ActionNode>();
  for (const action of options.actions) {
    registry.set(action.id, action);
  }
  const plan: ActionNode[] = [];
  const satisfied: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const fail = (code: string, message: string): never => {
    throw Object.assign(new Error(message), { code });
  };

  const visit = (node: ActionNode): void => {
    if (visiting.has(node.id)) {
      fail("HTN_CYCLE_DETECTED", `cyclic autoSatisfyBy chain through "${node.id}"`);
    }
    if (visited.has(node.id)) return;
    visiting.add(node.id);
    for (const precondition of node.preconditions ?? []) {
      const value = options.facts[precondition];
      if (value === true) {
        satisfied.push(precondition);
        continue;
      }
      const satisfierId = node.autoSatisfyBy?.[precondition];
      const satisfier = satisfierId === undefined ? undefined : registry.get(satisfierId);
      if (satisfier === undefined) {
        fail(
          "PRECONDITION_UNSATISFIED",
          `precondition "${precondition}" is unmet and no satisfier is registered for "${node.id}"`,
        );
      }
      if (satisfier !== undefined) visit(satisfier);
    }
    visiting.delete(node.id);
    visited.add(node.id);
    plan.push(node);
  };

  visit(options.chosen);
  return { plan, satisfied };
}
