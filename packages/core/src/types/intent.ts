/**
 * Task 12B STEP 1 — the tool-agnostic intent/action contracts.
 *
 * ZERO framework names here: `ContextFacts`, `WhenExpr`, `ActionNode`,
 * `FactExtractor`, and `OrionExtensionPack` are pure vocabulary that ANY
 * extension pack (Next.js/shadcn today; Python/Go/Rust/Cloud tomorrow)
 * registers into — core never learns what a "shadcn" is.
 */

/** Flat, JSON-serializable perception facts (from `@orionstack/graph`). */
export type ContextFactValue = string | number | boolean | readonly string[];
export type ContextFacts = Readonly<Record<string, ContextFactValue>>;

/**
 * The recursive `when` predicate AST pruning impossible actions BEFORE any
 * AI token is spent. Evaluated purely by {@link evaluateWhenExpr}.
 */
export type WhenExpr =
  | { readonly eq: readonly [string, ContextFactValue] }
  | { readonly neq: readonly [string, ContextFactValue] }
  | { readonly in: readonly [string, readonly ContextFactValue[]] }
  | { readonly gt: readonly [string, number] }
  | { readonly exists: string }
  | { readonly not: WhenExpr }
  | { readonly all: readonly WhenExpr[] }
  | { readonly any: readonly WhenExpr[] };

/**
 * Evaluates a `when` expression against the facts. Unknown keys read as
 * `undefined` (so `exists` is false and comparisons fail closed).
 */
export function evaluateWhenExpr(expr: WhenExpr, facts: ContextFacts): boolean {
  if ("not" in expr) return !evaluateWhenExpr(expr.not, facts);
  if ("all" in expr) return expr.all.every((sub) => evaluateWhenExpr(sub, facts));
  if ("any" in expr) return expr.any.some((sub) => evaluateWhenExpr(sub, facts));
  if ("exists" in expr) return facts[expr.exists] !== undefined;
  if ("eq" in expr) return facts[expr.eq[0]] === expr.eq[1];
  if ("neq" in expr) return facts[expr.neq[0]] !== expr.neq[1];
  if ("in" in expr) {
    const value = facts[expr.in[0]];
    if (value === undefined) return false;
    const candidates = expr.in[1] as readonly unknown[];
    // Scalar fact: membership in the candidate list. Array fact: ANY entry
    // in the candidate list (union membership).
    return Array.isArray(value)
      ? value.some((entry) => candidates.includes(entry))
      : candidates.includes(value);
  }
  if ("gt" in expr) {
    const value = facts[expr.gt[0]];
    return typeof value === "number" && value > expr.gt[1];
  }
  return false;
}

/** The 7 root intent domains (Level 1 of the hierarchical tree). */
export type IntentBranchId =
  | "bootstrap"
  | "tool_integrate"
  | "surface_create"
  | "surgical_modify"
  | "logic_refactor"
  | "quality_verify"
  | "runtime_ops";

export const INTENT_BRANCHES: readonly IntentBranchId[] = [
  "bootstrap",
  "tool_integrate",
  "surface_create",
  "surgical_modify",
  "logic_refactor",
  "quality_verify",
  "runtime_ops",
];

/** What one action execution receives and returns (tool-agnostic). */
export interface ActionExecutionContext {
  readonly projectRoot: string;
  readonly facts: ContextFacts;
  /** The user's raw intent text. */
  readonly intent: string;
  /** Optional route/props/spec passthrough from the CLI. */
  readonly route?: string;
  readonly props?: Record<string, unknown>;
  readonly spec?: unknown;
  /** Dry-run passthrough (surgical engines honor it). */
  readonly dryRun?: boolean;
}

export interface ActionExecutionResult {
  readonly ok: boolean;
  readonly files?: readonly string[];
  readonly summary: string;
}

/**
 * One node in the intent tree. `when` prunes impossible actions against
 * the facts; `preconditions` are fact keys that must be TRUE before
 * execution; `autoSatisfyBy` maps a missing precondition fact to the
 * ActionNode id that fulfills it (the HTN planner resolves recursively).
 */
export interface ActionNode {
  readonly id: string;
  readonly branch: IntentBranchId;
  /** Human description — the decision model's criteria for this option. */
  readonly description: string;
  readonly when?: WhenExpr;
  readonly preconditions?: readonly string[];
  readonly autoSatisfyBy?: Readonly<Record<string, string>>;
  readonly workersRequired?: readonly string[];
  readonly execute: (ctx: ActionExecutionContext) => Promise<ActionExecutionResult>;
}

/** Extracts domain facts into ContextFacts (perception, zero AI tokens). */
export interface FactExtractor {
  readonly id: string;
  extract: (projectRoot: string, graphData?: unknown) => Promise<ContextFacts>;
}

/** A community/built-in extension pack. */
export interface OrionExtensionPack {
  readonly id: string;
  readonly version: string;
  readonly factExtractors?: readonly FactExtractor[];
  /** Option adapters map pack-local option names onto Orion recipes. */
  readonly optionAdapters?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Recipe ids the pack contributes (resolved through the recipe loader). */
  readonly recipes?: readonly string[];
  /** Worker ids the pack contributes. */
  readonly workers?: readonly string[];
  readonly actions?: readonly ActionNode[];
}
