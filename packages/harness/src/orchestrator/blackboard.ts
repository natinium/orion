import type { BlackboardSnapshot } from "@orionstack/core";

/**
 * `OrionBlackboard` (Task 11B STEP 3) — the shared, typed orchestration
 * store. Workers WRITE facts + log lines only through the board; they READ
 * an immutable snapshot handed to them at run time, so parallel workers can
 * never observe each other's half-written state.
 */

/** Mutable store behind the snapshot boundary. */
export class OrionBlackboard {
  private readonly facts = new Map<string, Map<string, unknown>>();
  private readonly logEntries: string[] = [];
  private readonly committed: Set<string> = new Set();
  private readonly locked: Set<string> = new Set();

  /** Records facts for one worker (JSON values, shallow-copied). */
  recordFacts(workerId: string, entries: Readonly<Record<string, unknown>>): void {
    let workerFacts = this.facts.get(workerId);
    if (workerFacts === undefined) {
      workerFacts = new Map<string, unknown>();
      this.facts.set(workerId, workerFacts);
    }
    for (const [key, value] of Object.entries(entries)) {
      workerFacts.set(key, value);
    }
  }

  /** Appends one log line attributed to a worker. */
  logLine(workerId: string, line: string): void {
    this.logEntries.push(`[${workerId}] ${line}`);
  }

  /** Marks a file as committed (Stage 3 bookkeeping). */
  markCommitted(path: string): void {
    this.committed.add(path);
  }

  /** Marks a resource as locked/pending (Stage 3 bookkeeping). */
  markLocked(resource: string): void {
    this.locked.add(resource);
  }

  /** Reads one fact across all workers (first match wins). */
  readFact<T = unknown>(key: string): T | undefined {
    for (const workerFacts of this.facts.values()) {
      if (workerFacts.has(key)) {
        return workerFacts.get(key) as T;
      }
    }
    return undefined;
  }

  /** The immutable view handed to workers. */
  snapshot(): BlackboardSnapshot {
    const frozenFacts: Record<string, Readonly<Record<string, unknown>>> = {};
    for (const [workerId, workerFacts] of this.facts.entries()) {
      frozenFacts[workerId] = Object.freeze({ ...Object.fromEntries(workerFacts.entries()) });
    }
    return Object.freeze({
      facts: Object.freeze(frozenFacts),
      committedFiles: Object.freeze([...this.committed]),
      lockedResources: Object.freeze([...this.locked]),
      log: Object.freeze([...this.logEntries]),
    });
  }
}
