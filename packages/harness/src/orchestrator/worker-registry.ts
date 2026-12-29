import type { WorkerSpec } from "@orionstack/core";
import { CORE_WORKER_SPECS } from "./workers/core";
import { SPECIALIST_WORKER_SPECS } from "./workers/specialists";

/**
 * Worker registry (Task 11B STEP 3) — the 4 mandatory core workers plus the
 * 9 decision-selected specialists, with a clean extension point for custom
 * community workers.
 */

/** The full built-in worker library (core + specialists). */
export const BUILTIN_WORKER_SPECS: readonly WorkerSpec[] = [
  ...CORE_WORKER_SPECS,
  ...SPECIALIST_WORKER_SPECS,
];

/** Registry with custom-worker extension. */
export class WorkerRegistry {
  private readonly specs = new Map<string, WorkerSpec>();

  constructor(initial: readonly WorkerSpec[] = BUILTIN_WORKER_SPECS) {
    for (const spec of initial) {
      this.specs.set(spec.id, spec);
    }
  }

  /** Registers (or replaces) one worker spec. */
  register(spec: WorkerSpec): this {
    this.specs.set(spec.id, spec);
    return this;
  }

  /** All registered specs (core first, then specialists, then custom). */
  list(): readonly WorkerSpec[] {
    return [...this.specs.values()];
  }

  /** One spec by id (undefined when absent). */
  get(id: string): WorkerSpec | undefined {
    return this.specs.get(id);
  }

  /** Every spec of one tier. */
  byTier(tier: WorkerSpec["tier"]): readonly WorkerSpec[] {
    return this.list().filter((spec) => spec.tier === tier);
  }
}
