import { describe, expect, it } from "vitest";
import type { OptionCategory, UnifiedOption } from "../types";
import { DEFAULT_MAX_QUESTIONS, narrowOptionsForTask } from "../narrow";

function option(
  key: string,
  category: OptionCategory,
  overrides: Partial<UnifiedOption> = {},
): UnifiedOption {
  return {
    key,
    library: "shadcn",
    libraryVersion: "4.24.1",
    category,
    kind: "choice",
    instructions: `Decide ${key.replaceAll("__", " ")} for the composed UI.`,
    criteria: { a: "a value", b: "b value" },
    defaultValue: "a",
    compilerSupported: true,
    ...overrides,
  };
}

const CORPUS: readonly UnifiedOption[] = [
  option("shadcn__style", "theme_layout"),
  option("shadcn__radius", "theme_layout"),
  option("shadcn__baseColor", "theme_layout"),
  option("tailwind__mode", "theme_layout"),
  option("tailwind__max_width", "theme_layout"),
  option("layout__root_shell", "page_structure", { library: "grammar" }),
  option("shadcn__button_variant", "region_form"),
  option("form__engine", "region_form", { library: "grammar" }),
  option("shadcn__badge_variant", "region_list"),
  option("list__item_style", "region_list", { library: "grammar" }),
  option("table__enableSorting", "region_table", { library: "tanstack-table" }),
  option("next__experimental_thing", "nextjs_config", { compilerSupported: false }),
];

describe("narrowOptionsForTask", () => {
  it("filters strictly to the requested categories", () => {
    const result = narrowOptionsForTask({
      options: CORPUS,
      categories: ["theme_layout"],
      prompt: "dark todo card",
    });
    expect(result.options.every((entry) => entry.category === "theme_layout")).toBe(true);
    expect(result.options.length).toBe(5);
  });

  it("excludes non-supported options unless inspection opts in", () => {
    const excluded = narrowOptionsForTask({
      options: CORPUS,
      categories: ["nextjs_config"],
      prompt: "next config",
    });
    expect(excluded.options).toHaveLength(0);

    const included = narrowOptionsForTask({
      options: CORPUS,
      categories: ["nextjs_config"],
      prompt: "next config",
      includeNonSupported: true,
    });
    expect(included.options).toHaveLength(1);
  });

  it("ranks prompt-relevant options first via MiniSearch", () => {
    const result = narrowOptionsForTask({
      options: CORPUS,
      categories: ["region_form", "region_list"],
      prompt: "form input with button variant and priority badge",
    });
    expect(result.options.length).toBeGreaterThan(0);
    const first = result.options[0];
    expect(first).toBeDefined();
    expect(["shadcn__button_variant", "form__engine", "shadcn__badge_variant"]).toContain(
      first?.key,
    );
  });

  it("caps output strictly at maxQuestions (default 35)", () => {
    const big = Array.from({ length: 120 }, (_, index) =>
      option(`grammar__opt_${index}`, "page_structure", { library: "grammar" }),
    );
    const result = narrowOptionsForTask({
      options: big,
      categories: ["page_structure"],
      prompt: "opt",
    });
    expect(result.options.length).toBe(DEFAULT_MAX_QUESTIONS);
    const custom = narrowOptionsForTask({
      options: big,
      categories: ["page_structure"],
      prompt: "opt",
      maxQuestions: 7,
    });
    expect(custom.options.length).toBe(7);
  });

  it("always includes the structural anchor keys first", () => {
    const result = narrowOptionsForTask({
      options: CORPUS,
      categories: ["theme_layout", "page_structure"],
      prompt: "totally unrelated gibberish query",
      alwaysIncludeKeys: ["layout__root_shell"],
      maxQuestions: 2,
    });
    expect(result.options[0]?.key).toBe("layout__root_shell");
    expect(result.options.length).toBeLessThanOrEqual(2);
  });

  it("never exceeds the cap even with anchors", () => {
    const big = Array.from({ length: 60 }, (_, index) =>
      option(`grammar__anchor_${index}`, "page_structure", { library: "grammar" }),
    );
    const result = narrowOptionsForTask({
      options: big,
      categories: ["page_structure"],
      prompt: "anchor",
      alwaysIncludeKeys: ["grammar__anchor_0", "grammar__anchor_1", "grammar__anchor_2"],
      maxQuestions: 10,
    });
    expect(result.options.length).toBe(10);
    expect(result.options.slice(0, 3).map((entry) => entry.key)).toEqual([
      "grammar__anchor_0",
      "grammar__anchor_1",
      "grammar__anchor_2",
    ]);
  });

  it("is deterministic for identical inputs", () => {
    const run = () =>
      narrowOptionsForTask({
        options: CORPUS,
        categories: ["theme_layout", "region_form"],
        prompt: "centered card with a submit button",
      });
    expect(run().options.map((entry) => entry.key)).toEqual(
      run().options.map((entry) => entry.key),
    );
  });

  it("reports telemetry counts", () => {
    const result = narrowOptionsForTask({
      options: CORPUS,
      categories: ["theme_layout"],
      prompt: "mode and radius",
    });
    expect(result.tier1Count).toBe(5);
    expect(result.tier2Count).toBeGreaterThan(0);
  });
});

describe("narrowOptionsForTask edges", () => {
  it("indexes options without criteria for ranking", () => {
    const bare = option("grammar__bare_flag", "page_structure", { criteria: undefined });
    const result = narrowOptionsForTask({
      options: [bare, ...CORPUS.slice(0, 2)],
      categories: ["page_structure", "theme_layout"],
      prompt: "bare flag",
    });
    expect(result.options.some((entry) => entry.key === "grammar__bare_flag")).toBe(true);
  });

  it("ignores anchor keys that do not exist in the corpus", () => {
    const result = narrowOptionsForTask({
      options: CORPUS,
      categories: ["theme_layout"],
      prompt: "unrelated gibberish",
      alwaysIncludeKeys: ["ghost__missing_key"],
      maxQuestions: 3,
    });
    expect(result.options.every((entry) => entry.key !== "ghost__missing_key")).toBe(true);
    expect(result.options.length).toBeLessThanOrEqual(3);
  });
});
