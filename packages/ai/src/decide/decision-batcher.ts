import {
  EXIT_CODES,
  OrionError,
  type WorkerDecisionAnswer,
  type WorkerDecisionQuestion,
} from "@orionstack/core";
import { guardedDecide, type GuardedDecideOutcome, type GuardedDecideOptions } from "./call-guard";

/**
 * `DecisionBatcher` (Task 11B STEP 2) — DataLoader-style coalescing in front
 * of one real `experimental_decide` transport.
 *
 * Multiple parallel workers (and parallel tree checks) fire `ask()` calls
 * concurrently. Every call enqueues into the ACTIVE window; a `windowMs`
 * timer (or a full batch, or a microtask when `windowMs === 0`) flushes the
 * whole window as ONE `guardedDecide` call — one HTTP round-trip, one
 * shared-context billing event — and resolves every individual caller
 * Promise with its exact answer + calibrated confidence. Windows larger
 * than `maxBatchSize` shard cleanly into several guarded calls so the Free
 * Tier `50K TPM` budget stays safe.
 */

/** Key validation: the Google decisions key contract. */
const GOOGLE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** One queued `ask()` awaiting the window flush. */
interface QueuedAsk {
  readonly question: WorkerDecisionQuestion;
  readonly resolve: (answer: WorkerDecisionAnswer) => void;
  readonly reject: (error: unknown) => void;
}

/** Aggregate batcher statistics (surfaced in `orion build --json`). */
export interface DecisionBatcherStats {
  readonly totalQuestions: number;
  readonly apiCallsExecuted: number;
  readonly shards: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalLatencyMs: number;
  readonly estimatedCostUsd: number;
}

/** Construction options. */
export interface DecisionBatcherOptions {
  /** Explicit decision model instance (never a bare string id). */
  readonly model: GuardedDecideOptions["model"];
  /** Model id for telemetry. */
  readonly modelId: string;
  /** Shared decision state (prompt, spec JSON, …) for the whole run. */
  state: string | Readonly<Record<string, unknown>> | readonly unknown[];
  /** Coalescing window in ms (0 = flush on the microtask queue). */
  readonly windowMs?: number;
  /** Maximum questions per single decision call (shard size). */
  readonly maxBatchSize?: number;
  /** Backoff knobs forwarded to `guardedDecide`. */
  readonly maxAttempts?: number;
  /** Sleep override (tests). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** PRNG override for deterministic jitter (tests). */
  readonly random?: () => number;
}

/** The calibrated answer for one keyed question (bus-facing alias). */
export type CoalescedDecisionAnswer = WorkerDecisionAnswer;

/**
 * Builds the guarded-decide question map entry for one worker question.
 * The AI SDK's decision contract (verified against ai@7.1.15's
 * `validateDecisionInput`): `choice` carries `criteria` as a NONEMPTY
 * option map (option -> description), `score` carries `criteria` as an
 * ordered level array, `boolean` carries instructions only.
 */
function toSdkQuestion(question: WorkerDecisionQuestion): Record<string, unknown> {
  switch (question.kind) {
    case "boolean":
      return {
        type: "boolean",
        instructions: question.instructions,
      };
    case "choice": {
      const options = question.options ?? [];
      if (options.length === 0) {
        throw new OrionError(
          `Choice question "${question.key}" carries no options — the SDK requires a nonempty criteria map.`,
          { code: "CONFIG_INVALID", details: { key: question.key } },
        );
      }
      return {
        type: "choice",
        instructions: question.instructions,
        criteria: Object.fromEntries(options.map((option) => [option, option])),
      };
    }
    case "score": {
      const levels = question.levels ?? [];
      if (levels.length === 0) {
        throw new OrionError(
          `Score question "${question.key}" carries no levels — the SDK requires at least one ordered level.`,
          { code: "CONFIG_INVALID", details: { key: question.key } },
        );
      }
      return {
        type: "score",
        instructions: question.instructions,
        criteria: [...levels],
      };
    }
  }
}

/**
 * Reads one calibrated confidence for a key from the guarded outcome's
 * provider metadata (`google.confidence.<key>`), defaulting to 0.
 */
function confidenceFor(outcome: GuardedDecideOutcome, key: string): number {
  const metadata = outcome.result.providerMetadata;
  if (typeof metadata !== "object" || metadata === null) {
    return 0;
  }
  const namespace = (metadata as Record<string, unknown>)["google"];
  if (typeof namespace !== "object" || namespace === null) {
    return 0;
  }
  const confidence = (namespace as Record<string, unknown>)["confidence"];
  if (typeof confidence !== "object" || confidence === null) {
    return 0;
  }
  const value = (confidence as Record<string, unknown>)[key];
  return typeof value === "number" ? value : 0;
}

/** Coalescing decision bus (the orchestrator's `WorkerDecisionBus`). */
export class DecisionBatcher {
  private readonly queue: QueuedAsk[] = [];
  private readonly pendingKeys = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly stats: {
    totalQuestions: number;
    apiCallsExecuted: number;
    shards: number;
    totalInputTokens: number;
    totalLatencyMs: number;
  } = {
    totalQuestions: 0,
    apiCallsExecuted: 0,
    shards: 0,
    totalInputTokens: 0,
    totalLatencyMs: 0,
  };

  constructor(private readonly options: DecisionBatcherOptions) {}

  /** Window length in ms (0 = microtask flush). */
  private get windowMs(): number {
    return this.options.windowMs ?? 10;
  }

  /** Maximum questions per single decision call. */
  private get maxBatchSize(): number {
    return Math.max(1, this.options.maxBatchSize ?? 50);
  }

  /**
   * Enqueues one keyed question. Concurrent callers within the window are
   * coalesced into a single guarded decision call.
   */
  ask(question: WorkerDecisionQuestion): Promise<CoalescedDecisionAnswer> {
    if (!GOOGLE_KEY_PATTERN.test(question.key)) {
      return Promise.reject(
        new OrionError(
          `Decision key "${question.key}" violates the ^[A-Za-z0-9_-]{1,64}$ contract.`,
          { code: "CONFIG_INVALID", details: { key: question.key } },
        ),
      );
    }
    if (this.pendingKeys.has(question.key)) {
      return Promise.reject(
        new OrionError(
          `Duplicate decision key "${question.key}" inside one coalescing window — merge the questions or rename the key.`,
          {
            code: "DUPLICATE_DECISION_KEY",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
            details: { key: question.key, windowSize: this.queue.length },
          },
        ),
      );
    }
    this.pendingKeys.add(question.key);
    this.stats.totalQuestions += 1;
    return new Promise<CoalescedDecisionAnswer>((resolve, reject) => {
      this.queue.push({ question, resolve, reject });
      if (this.queue.length >= this.maxBatchSize) {
        this.flush();
        return;
      }
      if (this.timer === undefined) {
        if (this.windowMs === 0) {
          // Microtask flush — batch everything already queued this tick.
          queueMicrotask(() => this.flushIfPending());
        } else {
          this.timer = setTimeout(() => {
            this.timer = undefined;
            this.flushIfPending();
          }, this.windowMs);
        }
      }
    });
  }

  /**
   * Updates the shared decision state (Task 11F BUG 2). Subsequent
   * `ask()` calls in later windows carry the enriched evidence so the
   * completion judge sees the tree's structural decisions.
   */
  updateState(state: string | Readonly<Record<string, unknown>> | readonly unknown[]): void {
    this.options.state = state;
  }

  /** Aggregate statistics for the current run. */
  getStats(): DecisionBatcherStats {
    return {
      totalQuestions: this.stats.totalQuestions,
      apiCallsExecuted: this.stats.apiCallsExecuted,
      shards: this.stats.shards,
      totalInputTokens: this.stats.totalInputTokens,
      // Decisions are 0-output-token calls by contract.
      totalOutputTokens: 0,
      totalLatencyMs: this.stats.totalLatencyMs,
      estimatedCostUsd: (this.stats.totalInputTokens / 1_000_000) * 0.1,
    };
  }

  /** Flushes when a timer/microtask fires and the queue is non-empty. */
  private flushIfPending(): void {
    if (this.queue.length > 0) {
      this.flush();
    }
  }

  /** Splits the queue into shards and resolves each caller with its answer. */
  private flush(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const batch = [...this.queue];
    this.queue.length = 0;
    for (const key of batch.map((entry) => entry.question.key)) {
      this.pendingKeys.delete(key);
    }
    if (batch.length === 0) {
      return;
    }
    const shards: QueuedAsk[][] = [];
    for (let index = 0; index < batch.length; index += this.maxBatchSize) {
      shards.push(batch.slice(index, index + this.maxBatchSize));
    }
    for (const shard of shards) {
      this.executeShard(shard);
    }
  }

  /** Runs ONE guarded decision call for a shard and dispatches answers. */
  private executeShard(shard: readonly QueuedAsk[]): void {
    const questions: Record<string, unknown> = {};
    for (const entry of shard) {
      questions[entry.question.key] = toSdkQuestion(entry.question);
    }
    void guardedDecide({
      model: this.options.model,
      modelId: this.options.modelId,
      state: this.options.state,
      questions,
      ...(this.options.maxAttempts === undefined ? {} : { maxAttempts: this.options.maxAttempts }),
      ...(this.options.sleep === undefined ? {} : { sleep: this.options.sleep }),
      ...(this.options.random === undefined ? {} : { random: this.options.random }),
    })
      .then((outcome) => {
        this.stats.apiCallsExecuted += 1;
        this.stats.shards += 1;
        this.stats.totalInputTokens += outcome.telemetry.inputTokens ?? 0;
        this.stats.totalLatencyMs += outcome.telemetry.latencyMs;
        const answers = outcome.result.answers;
        for (const entry of shard) {
          if (!(entry.question.key in answers)) {
            entry.reject(
              new OrionError(
                `The decision model returned no answer for key "${entry.question.key}".`,
                { code: "DECISION_MODEL_ERROR", details: { key: entry.question.key } },
              ),
            );
            continue;
          }
          entry.resolve({
            key: entry.question.key,
            answer: answers[entry.question.key],
            confidence: confidenceFor(outcome, entry.question.key),
          });
        }
      })
      .catch((error) => {
        this.stats.apiCallsExecuted += 1;
        this.stats.shards += 1;
        for (const entry of shard) {
          entry.reject(error);
        }
      });
  }
}
