import type { WorkProposal } from "@orionstack/core";

/**
 * Race-free resource locks (Task 11B STEP 3).
 *
 * Multiple parallel workers may propose writes to the SAME shared files
 * (manifest, theme CSS, layout, tsconfig). The lock manager serializes
 * commits per resource through promise chains and — to make lock ordering
 * deterministic — every multi-resource acquire takes the locks in one
 * canonical (sorted) order, making deadlock structurally impossible.
 */

/** Per-resource promise chain. */
const chains = new Map<string, Promise<void>>();

/**
 * Runs `fn` while holding ALL `resources` (acquired in canonical sorted
 * order, released in reverse). Nested/conflicting acquires from concurrent
 * callers serialize behind the existing chain.
 */
export async function withResourceLocks(
  resources: readonly string[],
  fn: () => Promise<void> | void,
): Promise<void> {
  const canonical = [...new Set(resources)].sort();
  const previous = canonical.map((resource) => chains.get(resource) ?? Promise.resolve());
  const gate = Promise.all(previous);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Every future acquirer of ANY held resource waits behind this commit.
  for (const resource of canonical) {
    chains.set(
      resource,
      gate.then(() => held),
    );
  }
  await gate;
  try {
    await fn();
  } finally {
    release();
  }
}

/** Resources two proposals BOTH touch (the conflict set for ordering). */
export function sharedResources(
  left: readonly string[],
  right: readonly string[],
): readonly string[] {
  const rightSet = new Set(right);
  return left.filter((resource) => rightSet.has(resource));
}

/**
 * Partitions one proposal's file writes into LOCKED (shared-resource)
 * paths and DISJOINT paths — locked writes commit sequentially in
 * canonical resource order, disjoint writes flush concurrently.
 */
export function partitionProposalWrites(proposal: WorkProposal): {
  readonly lockedWrites: WorkProposal["fileWrites"];
  readonly disjointWrites: WorkProposal["fileWrites"];
} {
  const lockSet = new Set(proposal.resourceLocks);
  const lockedWrites = proposal.fileWrites.filter((write) => lockSet.has(write.path));
  const disjointWrites = proposal.fileWrites.filter((write) => !lockSet.has(write.path));
  return { lockedWrites, disjointWrites };
}

/**
 * Orders proposals for the commit stage: proposals touching shared
 * resources run first, in a stable order derived from their sorted lock
 * lists — so every shared file has ONE deterministic commit sequence.
 */
export function orderProposalsForCommit(
  proposals: readonly WorkProposal[],
): readonly WorkProposal[] {
  return [...proposals].sort((left, right) => {
    const leftLocks = left.resourceLocks.length > 0 ? left.resourceLocks : ["\uffff"];
    const rightLocks = right.resourceLocks.length > 0 ? right.resourceLocks : ["\uffff"];
    return leftLocks.join("\u0000").localeCompare(rightLocks.join("\u0000"));
  });
}
