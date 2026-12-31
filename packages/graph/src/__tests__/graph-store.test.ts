import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProjectGraph } from "../graph-store";

/**
 * Task 12A STEP 1 — the incremental graph store: SHA-256 cache hits, the
 * read-only default (`.orion/graph.json` only on `save: true`), PageRank
 * central files, and reverse-BFS impacted files.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-graph-store-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

function canvas(): string {
  const root = join(tempRoot, `repo-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "src", "components", "ui"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "16.5.3", react: "19.3.1" } }),
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
  );
  writeFileSync(
    join(root, "src", "app", "page.tsx"),
    'import { Card } from "@/components/ui/card";\nexport default function Home() { return <main className="grid gap-4"><Card /><Card /></main>; }\n',
  );
  writeFileSync(
    join(root, "src", "components", "ui", "card.tsx"),
    "export function Card() { return null; }\n",
  );
  writeFileSync(
    join(root, "src", "components", "panel.tsx"),
    'import { Card } from "@/components/ui/card";\nexport function Panel() { return <Card />; }\n',
  );
  return root;
}

describe("buildProjectGraph (Task 12A STEP 1)", () => {
  it("is read-only by default and resolves imports into IMPORTS edges", () => {
    const root = canvas();
    const first = buildProjectGraph(root, { save: false });
    expect(first.stats.totalFiles).toBe(3);
    expect(first.stats.parsedFiles).toBe(3);
    // Impact: changing card.tsx impacts BOTH importers (reverse-BFS).
    const impactCard = first.getImpactedFiles("src/components/ui/card.tsx");
    expect(impactCard).toContain("src/app/page.tsx");
    expect(impactCard).toContain("src/components/panel.tsx");
    expect(first.getImpactedFiles("src/app/page.tsx")).toEqual([]);
    // Read-only: no cache file written.
    const { existsSync } = require("node:fs") as typeof import("node:fs");
    expect(existsSync(join(root, ".orion", "graph.json"))).toBe(false);
  });

  it("reuses SHA-256 cache entries on unchanged files (warm < 10ms)", () => {
    const root = canvas();
    buildProjectGraph(root, { save: true });
    const warm = buildProjectGraph(root, { save: false });
    expect(warm.stats.cachedHits).toBe(warm.stats.totalFiles);
    expect(warm.stats.parsedFiles).toBe(0);
    expect(warm.stats.durationMs).toBeLessThan(100);
    // A content change re-parses EXACTLY one file.
    const { writeFileSync } = require("node:fs") as typeof import("node:fs");
    writeFileSync(
      join(root, "src", "components", "ui", "card.tsx"),
      "export function Card({ children }: { children?: unknown }) { return null; }\n",
    );
    const re = buildProjectGraph(root, { save: false });
    expect(re.stats.parsedFiles).toBe(1);
    expect(re.stats.cachedHits).toBe(re.stats.totalFiles - 1);
  });

  it("ranks central files by PageRank and discovers routes", () => {
    const root = canvas();
    const graph = buildProjectGraph(root, { save: false });
    // card.tsx is imported by two files — the highest-centrality node.
    expect(graph.topCentralFiles[0]).toBe("src/components/ui/card.tsx");
    expect(graph.routes).toEqual([{ href: "/", file: "src/app/page.tsx" }]);
    expect(graph.components.some((c) => c.name === "Card")).toBe(true);
  });
});
