import type { ActionNode, ContextFacts, OrionExtensionPack } from "@orionstack/core";

/**
 * Task 12B STEP 3 — the ExtensionPack registry: built-in packs register
 * here; local `.orion/packs/*` and npm `orion-pack-*` packages plug in
 * WITHOUT editing core (the pack API is the only coupling point).
 */

export class ExtensionPackRegistry {
  private readonly packs = new Map<string, OrionExtensionPack>();

  register(pack: OrionExtensionPack): void {
    this.packs.set(pack.id, pack);
  }

  unregister(id: string): void {
    this.packs.delete(id);
  }

  /** Every registered action across all packs (intent-tree candidates). */
  allActions(): readonly ActionNode[] {
    const actions: ActionNode[] = [];
    for (const pack of this.packs.values()) {
      actions.push(...(pack.actions ?? []));
    }
    return actions;
  }

  /** Runs every registered fact extractor and merges the results. */
  async extractFacts(projectRoot: string, graphData?: unknown): Promise<ContextFacts> {
    const merged: Record<string, unknown> = {};
    for (const pack of this.packs.values()) {
      for (const extractor of pack.factExtractors ?? []) {
        const facts = await extractor.extract(projectRoot, graphData);
        Object.assign(merged, facts);
      }
    }
    return merged as ContextFacts;
  }

  packIds(): readonly string[] {
    return [...this.packs.keys()];
  }
}
