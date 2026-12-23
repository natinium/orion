import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * "use client" directive preservation (Task 08 D3.3).
 *
 * `@orionstack/next` ships a client subpath (`@orionstack/next/client`) whose
 * entry must carry the `"use client"` directive so Next.js treats every
 * re-exported component as a client component. The tsdown build runs with
 * `unbundle: true` (1:1 copy) precisely to keep the directives where they
 * were authored; the rolldown "may not be preserved" warning is filtered in
 * tsdown.config.ts as a false positive — these assertions are the proof.
 */

const dist = join(import.meta.dirname, "..", "..", "dist");

describe("use client directive preservation", () => {
  it("keeps the directive first in the emitted client entry", () => {
    const source = readFileSync(join(dist, "client.mjs"), "utf8");
    expect(source.startsWith('"use client";')).toBe(true);
  });

  it("keeps the directive on the emitted query-client chunk", () => {
    const source = readFileSync(join(dist, "query-client.mjs"), "utf8");
    expect(source.startsWith('"use client";')).toBe(true);
  });

  it("does NOT put the directive on the server entry", () => {
    const source = readFileSync(join(dist, "index.mjs"), "utf8");
    expect(source.startsWith('"use client";')).toBe(false);
  });
});
