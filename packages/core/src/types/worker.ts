/**
 * Tool-agnostic worker orchestration contracts (Task 11B STEP 1).
 *
 * The stable, publishable surface every built-in or community worker
 * implements. These types carry ZERO tool or framework names: workers
 * describe themselves (Wave 0 selection uses `description` as the decision
 * criterion), declare resource locks + dependencies, and return pure
 * in-memory `WorkProposal`s — the orchestrator owns ALL execution, locking,
 * and verification.
 */

import type { OrionRecipe } from "./recipe";

/** Rich context a calling agent (or human) may pass for decision accuracy. */
export interface RichContextPacket {
  readonly prompt: string;
  readonly brandMood?: string;
  readonly targetAudience?: string;
  readonly visualDirection?: string;
  readonly projectType?: string;
  readonly domainConstraints?: readonly string[];
  readonly existingFilesSummary?: string;
  readonly customInstructions?: string;
}

/** One recipe invocation a worker proposes (executed by the coordinator). */
export interface ProposedRecipeCall {
  readonly recipeId: string;
  readonly options?: Readonly<Record<string, unknown>>;
}

/** One file write a worker proposes (committed through the guardrails). */
export interface ProposedFileWrite {
  readonly path: string;
  readonly content: string;
  readonly overwrite?: "never" | "if_pristine" | "always";
}

/**
 * A worker's pure in-memory plan. Proposals carry NO execution — the
 * orchestrator serializes shared-resource commits and runs verification.
 */
export interface WorkProposal {
  readonly workerId: string;
  readonly recipeCalls: readonly ProposedRecipeCall[];
  readonly fileWrites: readonly ProposedFileWrite[];
  /** Shared resources this proposal touches (e.g. manifest/theme/layout files). */
  readonly resourceLocks: readonly string[];
  readonly notes?: readonly string[];
}

/** Core workers run on every project; specialists are decision-selected. */
export type WorkerTier = "core" | "specialist";

/** Lifecycle phase a worker belongs to (drives DAG ordering). */
export type WorkerPhase =
  | "preflight"
  | "scaffold"
  | "tool_setup"
  | "design"
  | "build"
  | "verify"
  | "ops";

/** Execution context handed to every worker run (immutable snapshot + bus). */
export interface WorkerExecutionContext {
  /** Immutable read-only view of the shared blackboard. */
  readonly blackboard: BlackboardSnapshot;
  /** Rich context packet (prompt + brand/audience/domain context). */
  readonly richContext: RichContextPacket;
  /**
   * Coalesced decision bus: concurrent `ask()` calls within a tick window
   * collapse into ONE batched decision call by the orchestrator.
   */
  readonly decisionBus: WorkerDecisionBus;
  /** Orchestration options (dry-run, watch, explicit overrides). */
  readonly options: Readonly<Record<string, unknown>>;
}

/**
 * The decision-bus surface workers see (implemented by the orchestrator's
 * `DecisionBatcher`). One keyed question per ask; answers + calibrated
 * confidence come back per key.
 */
export interface WorkerDecisionBus {
  readonly ask: (question: WorkerDecisionQuestion) => Promise<WorkerDecisionAnswer>;
}

/** One keyed decision question (Google contract-compatible key). */
export interface WorkerDecisionQuestion {
  readonly key: string;
  readonly kind: "boolean" | "choice" | "score";
  /** Positive-phrasing instructions (the decision criteria text). */
  readonly instructions: string;
  readonly options?: readonly string[];
  /** Score levels (for `kind: "score"`). */
  readonly levels?: readonly string[];
}

/** The calibrated answer for one keyed question. */
export interface WorkerDecisionAnswer {
  readonly key: string;
  /** Raw decision answer ({ probability } / { choice } / { levels }). */
  readonly answer: unknown;
  /** Calibrated confidence in [0, 1] (0 when the model omits it). */
  readonly confidence: number;
}

/** Full worker specification. */
export interface WorkerSpec {
  readonly id: string;
  readonly tier: WorkerTier;
  readonly phase: WorkerPhase;
  /**
   * What this worker does — used VERBATIM as the `noul` decision criterion
   * in Wave 0 specialist selection, so write it as a positive-phrasing
   * question ("Should … ?").
   */
  readonly description: string;
  /** Worker ids (or blackboard facts) that must complete first. */
  readonly requires?: readonly string[];
  /** Shared resources this worker's proposals typically lock. */
  readonly resourceLocks?: readonly string[];
  /** Facts this worker provides to the blackboard. */
  readonly provides?: readonly string[];
  readonly run: (ctx: WorkerExecutionContext) => Promise<WorkProposal | void>;
}

/** Wave 0 selection outcome. */
export interface WorkerSelectionResult {
  /** Always-active core worker ids. */
  readonly core: readonly string[];
  /** Specialists scoring >= the activation threshold. */
  readonly selected: readonly string[];
  /** Specialists the decision skipped. */
  readonly skipped: readonly string[];
  /** Per-specialist activation score in [0, 1]. */
  readonly scores: Readonly<Record<string, number>>;
}

/**
 * Recipe-document reference kept generic: workers propose recipe ids, the
 * orchestrator resolves them through the recipe engine's loader.
 */
export type WorkerRecipeRef = OrionRecipe["id"];

/** Immutable blackboard snapshot workers read (never write directly). */
export interface BlackboardSnapshot {
  /** All recorded facts (worker id -> fact key -> JSON value). */
  readonly facts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Files the current orchestration has committed so far. */
  readonly committedFiles: readonly string[];
  /** Locked resources currently held or pending commit. */
  readonly lockedResources: readonly string[];
  /** Orchestration log entries (worker id -> lines). */
  readonly log: readonly string[];
}
