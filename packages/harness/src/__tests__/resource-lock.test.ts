import { describe, expect, it } from "vitest";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkProposal } from "@orionstack/core";
import {
  orderProposalsForCommit,
  partitionProposalWrites,
  sharedResources,
  withResourceLocks,
} from "../orchestrator/resource-lock";

describe("resource locks (race-free commits)", () => {
  it("serializes concurrent writers to the same resource without losing patches", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-locks-"));
    const manifest = join(root, "package.json");
    writeFileSync(manifest, "{}\n");
    try {
      // Two concurrent workers patch the SAME manifest. Each reads the
      // CURRENT disk state inside the lock, so both patches survive.
      const patch = async (key: string, value: string): Promise<void> => {
        await withResourceLocks(["package.json"], () => {
          const current = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, string>;
          current[key] = value;
          writeFileSync(manifest, `${JSON.stringify(current, null, 2)}\n`);
        });
      };
      await Promise.all([patch("workerA", "alpha"), patch("workerB", "beta")]);
      const final = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, string>;
      expect(final.workerA).toBe("alpha");
      expect(final.workerB).toBe("beta");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets disjoint writers run concurrently (no artificial serialization)", async () => {
    const root = mkdtempSync(join(tmpdir(), "orion-locks-disjoint-"));
    try {
      const started: string[] = [];
      const finished: string[] = [];
      await Promise.all([
        withResourceLocks(["a.txt"], async () => {
          started.push("a");
          await new Promise((resolve) => setTimeout(resolve, 60));
          finished.push("a");
        }),
        withResourceLocks(["b.txt"], async () => {
          started.push("b");
          await new Promise((resolve) => setTimeout(resolve, 60));
          finished.push("b");
        }),
      ]);
      // Both STARTED before either finished — the disjoint locks never
      // serialized each other.
      expect(finished).toEqual(["a", "b"]);
      expect(started).toEqual(["a", "b"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("partitions proposal writes into locked vs disjoint sets", () => {
    const proposal: WorkProposal = {
      workerId: "w",
      recipeCalls: [],
      fileWrites: [
        { path: "package.json", content: "{}" },
        { path: "src/components/button.tsx", content: "export {}" },
        { path: "src/app/globals.css", content: ":root{}" },
      ],
      resourceLocks: ["package.json", "src/app/globals.css"],
    };
    const { lockedWrites, disjointWrites } = partitionProposalWrites(proposal);
    expect(lockedWrites.map((write) => write.path).sort()).toEqual([
      "package.json",
      "src/app/globals.css",
    ]);
    expect(disjointWrites.map((write) => write.path)).toEqual(["src/components/button.tsx"]);
  });

  it("orders proposals for commit by their sorted lock lists (deterministic DAG commit)", () => {
    const a: WorkProposal = {
      workerId: "b-worker",
      recipeCalls: [],
      fileWrites: [],
      resourceLocks: ["package.json"],
    };
    const b: WorkProposal = {
      workerId: "a-worker",
      recipeCalls: [],
      fileWrites: [],
      resourceLocks: ["components.json", "package.json"],
    };
    const c: WorkProposal = {
      workerId: "no-locks",
      recipeCalls: [],
      fileWrites: [],
      resourceLocks: [],
    };
    const ordered = orderProposalsForCommit([a, b, c]);
    // Lock-carrying proposals first (components.json+package.json before
    // package.json alone — canonical sorted-lock order), lock-free last.
    expect(ordered.map((proposal) => proposal.workerId)).toEqual([
      "a-worker",
      "b-worker",
      "no-locks",
    ]);
  });

  it("detects the shared-resource conflict set between two proposals", () => {
    expect(sharedResources(["a", "b", "c"], ["b", "c", "d"])).toEqual(["b", "c"]);
    expect(sharedResources(["a"], ["b"])).toEqual([]);
  });
});
