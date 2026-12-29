import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Task 11C STEP 2 — the domain-agnosticism contract: the RETIRED POC Todo
 * domain keys must NEVER reappear in `packages/ai/src/`. The grammar is
 * universal; UI selection comes from the reflected upstream catalog (Task
 * 11C STEP 1), not from hardcoded domain booleans.
 */

/** The retired POC Todo-domain KEY forms (grammar keys / tree literals). */
const RETIRED_DOMAIN_KEYS: readonly string[] = [
  "has_priority_badges",
  "has_filter_tabs",
  "list__has_toggle_checkbox",
  "list__has_enum_badge",
  "list__has_delete_button",
  "layout__primary_display",
  '"checklist"',
  "has_input_form",
  "has_stats_bar",
  "toggle_checkbox",
  "enum_badge",
  "delete_button",
];

/** Walks a directory and returns every .ts file path under it. */
function walkTs(dir: string): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTs(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("domain-agnostic grammar (Task 11C)", () => {
  it("packages/ai/src carries ZERO retired Todo domain keys", () => {
    const srcDir = join(__dirname, "..");
    const guardTestPath = join(__dirname, "domain-agnostic.test.ts");
    const files = walkTs(srcDir).filter((file) => file !== guardTestPath);
    expect(files.length).toBeGreaterThan(10);
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const key of RETIRED_DOMAIN_KEYS) {
        if (content.includes(key)) {
          violations.push(`${file}: ${key}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("the universal grammar exports the generic structural vocabulary", async () => {
    const { SHELL_LAYOUTS, SURFACES, COLLECTION_VIEWS, PATH_A_COVERAGE_THRESHOLD } =
      await import("../tree/attribute-grammar");
    expect(COLLECTION_VIEWS).toEqual(["row_list", "data_table", "card_grid", "none", "other"]);
    expect(SHELL_LAYOUTS).toContain("centered_container");
    expect(SURFACES).toContain("card");
    expect(PATH_A_COVERAGE_THRESHOLD).toBe(0.7);
  });
});
