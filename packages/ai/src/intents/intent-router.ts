import type { DecisionBatcher } from "../decide/decision-batcher";
import {
  INTENT_BRANCHES,
  type ActionNode,
  type ContextFacts,
  type IntentBranchId,
} from "@orionstack/core";
import { evaluateWhenExpr } from "@orionstack/core";

/**
 * Task 12B STEP 3 — the 2-LEVEL HIERARCHICAL INTENT ROUTER.
 *
 * Level 1: prune branches with ZERO `when`-eligible actions, then ask the
 * decision model for a `choice` across the surviving branches.
 * Level 2: prune actions inside the winning branch by `when(facts)`, then
 * ask for a `choice` across the eligible actions. Wrong-branch confidence
 * falls back through the standard confidence gate.
 */

export interface IntentRouteResult {
  readonly branch: IntentBranchId;
  readonly actionNode: ActionNode;
  readonly confidence: number;
  readonly telemetry: {
    readonly eligibleBranches: readonly IntentBranchId[];
    readonly eligibleActions: readonly string[];
    readonly decisionCalls: number;
  };
}

/** Filters actions to those whose `when` permits the facts. */
export function eligibleActionsForBranch(
  actions: readonly ActionNode[],
  branch: IntentBranchId,
  facts: ContextFacts,
): readonly ActionNode[] {
  return actions.filter(
    (action) =>
      action.branch === branch &&
      (action.when === undefined || evaluateWhenExpr(action.when, facts)),
  );
}

/** Branches with at least one eligible action. */
export function eligibleBranches(
  actions: readonly ActionNode[],
  facts: ContextFacts,
): readonly IntentBranchId[] {
  return INTENT_BRANCHES.filter(
    (branch) => eligibleActionsForBranch(actions, branch, facts).length > 0,
  );
}

export async function routeIntentHierarchically(options: {
  readonly batcher: DecisionBatcher;
  readonly actions: readonly ActionNode[];
  readonly facts: ContextFacts;
  readonly intent: string;
}): Promise<IntentRouteResult> {
  const { batcher, actions, facts, intent } = options;
  const branches = eligibleBranches(actions, facts);
  if (branches.length === 0) {
    // Fail closed: the caller surfaces NO_ELIGIBLE_ACTION.
    throw Object.assign(new Error("no eligible action for the perceived repo state"), {
      code: "NO_ELIGIBLE_ACTION",
    });
  }
  // ── Level 1: branch choice ────────────────────────────────────────────
  const branchAnswer = await batcher.ask({
    key: "intent_branch",
    kind: "choice",
    instructions:
      `The user wants: "${intent}". Perceived repo state: ${JSON.stringify(facts)}. ` +
      `Which domain does this belong to? Pick exactly one.`,
    options: [...branches],
  });
  const branchChoice = (readChoice(branchAnswer.answer) ?? branches[0]) as IntentBranchId;
  // ── Level 2: action choice (when-pruned inside the winning branch) ────
  const eligible = eligibleActionsForBranch(actions, branchChoice, facts);
  if (eligible.length === 0) {
    throw Object.assign(new Error(`branch "${branchChoice}" has no eligible actions`), {
      code: "NO_ELIGIBLE_ACTION",
    });
  }
  const actionAnswer = await batcher.ask({
    key: "intent_action",
    kind: "choice",
    instructions:
      `The user wants: "${intent}". Pick the ACTION that fulfills it best ` +
      `(candidates: ${eligible.map((action) => `${action.id} — ${action.description}`).join("; ")}).`,
    options: eligible.map((action) => action.id),
  });
  const actionChoice = readChoice(actionAnswer.answer);
  const chosen =
    eligible.find((action) => action.id === actionChoice) ?? (eligible[0] as ActionNode);
  return {
    branch: branchChoice as IntentBranchId,
    actionNode: chosen,
    confidence: readConfidence(actionAnswer.confidence, branchAnswer.confidence),
    telemetry: {
      eligibleBranches: branches,
      eligibleActions: eligible.map((action) => action.id),
      decisionCalls: 2,
    },
  };
}

/** Reads the decided choice from a raw answer wrapper (or a bare string). */
function readChoice(answer: unknown): string | undefined {
  if (typeof answer === "string") return answer;
  if (answer !== null && typeof answer === "object" && "choice" in (answer as object)) {
    const choice = (answer as { choice?: unknown }).choice;
    if (typeof choice === "string") return choice;
  }
  return undefined;
}

/** Combines both decision confidences conservatively (the minimum). */
function readConfidence(actionConfidence: number, branchConfidence: number): number {
  return Math.min(actionConfidence, branchConfidence);
}
