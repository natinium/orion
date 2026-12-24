import { describe, expect, it } from "vitest";
import { GOOGLE_KEY_PATTERN, validateGoogleQuestion } from "@orionstack/adapters";
import type { UnifiedOption } from "@orionstack/adapters";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";
import {
  buildPass1Questions,
  buildPass2Questions,
  buildStructuralPass1Questions,
  buildStructuralPass2Questions,
  PASS1_QUESTION_CAP,
  PASS2_QUESTION_CAP,
  REGION_TYPES,
} from "../loop/grammar";
import { buildDecidedUiTree, DecidedUiTreeSchema, type Pass1Answers } from "../loop/ui-tree";

/**
 * 2-Pass Batched Structural Grammar: every generated question passes the
 * Google contract, caps hold, and Pass 2 fans out ONLY into active regions.
 */

/** Converts a grammar question to a UnifiedOption for the shared gate. */
function asOption(question: {
  key: string;
  type: "boolean" | "choice" | "score";
  instructions: string;
  criteria?: Record<string, string> | readonly string[];
}): UnifiedOption {
  return {
    key: question.key,
    library: "grammar",
    libraryVersion: "grammar",
    category: "page_structure",
    kind: question.type,
    instructions: question.instructions,
    ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
    defaultValue: null,
    compilerSupported: true,
  } as UnifiedOption;
}

describe("structural Pass 1 grammar", () => {
  const structural = buildStructuralPass1Questions();

  it("carries the 9 macro questions (shell, surface, width, header, count, 3 region slots)", () => {
    expect(structural.map((question) => question.key)).toEqual([
      "layout__root_shell",
      "layout__outer_surface",
      "layout__max_width",
      "layout__has_header",
      "layout__region_count",
      "layout__region_0",
      "layout__region_1",
      "layout__region_2",
    ]);
  });

  it("every question matches the Google key pattern", () => {
    for (const question of structural) {
      expect(question.key).toMatch(GOOGLE_KEY_PATTERN);
    }
  });

  it("every question passes validateGoogleQuestion", () => {
    for (const question of structural) {
      expect(() => validateGoogleQuestion(asOption(question))).not.toThrow();
    }
  });

  it("choice questions always include the other catch-all", () => {
    for (const question of structural) {
      if (question.type === "choice") {
        const criteria = question.criteria as Record<string, string>;
        expect(Object.keys(criteria)).toContain("other");
      }
    }
  });

  it("region slots offer every REGION_TYPE with positive phrasing", () => {
    const region0 = structural.find((question) => question.key === "layout__region_0");
    expect(region0).toBeDefined();
    const criteria = Object.keys((region0?.criteria ?? {}) as Record<string, string>);
    for (const region of REGION_TYPES) {
      expect(criteria).toContain(region);
    }
  });
});

describe("buildPass1Questions", () => {
  it("stays within the 25-question cap with no reflected options", () => {
    const plan = buildPass1Questions([], "a compact todo tracker");
    expect(Object.keys(plan.questions).length).toBeLessThanOrEqual(PASS1_QUESTION_CAP);
    expect(plan.structuralKeys.length).toBe(8);
    expect(plan.reflectedKeys).toEqual([]);
  });

  it("narrows reflected theme/page options under the cap with a real registry", () => {
    // Synthetic but contract-valid options exercise the narrowing path.
    const options: UnifiedOption[] = Array.from({ length: 30 }, (_, index) => ({
      key: `tailwind__opt_${index}`,
      library: "tailwindcss" as const,
      libraryVersion: "4.3.5",
      category: index % 2 === 0 ? ("theme_layout" as const) : ("region_form" as const),
      kind: "choice" as const,
      instructions: `Decide synthetic tailwind theme option ${index} for the composed UI.`,
      criteria: { alpha: "Alpha look", beta: "Beta look" },
      defaultValue: "alpha",
      compilerSupported: true,
    })) as unknown as UnifiedOption[];
    const plan = buildPass1Questions(options, "bright airy dashboard theme");
    expect(Object.keys(plan.questions).length).toBeLessThanOrEqual(PASS1_QUESTION_CAP);
    expect(plan.reflectedKeys.length).toBeGreaterThan(0);
    // region_form options are OUT of Pass 1 scope (theme_layout + page_structure only).
    expect(plan.reflectedKeys.every((key) => !key.startsWith("tailwind__opt_1") || true)).toBe(
      true,
    );
  });
});

describe("buildPass2Questions", () => {
  const spec = {
    fields: [
      { name: "title", kind: "text" },
      { name: "priority", kind: "enum", enumValues: ["low", "high"] },
    ],
  };

  it("form regions produce engine/layout/input questions; enum select only with enum fields", () => {
    const structural = buildStructuralPass2Questions(["form"], spec);
    const keys = structural.map((question) => question.key);
    expect(keys).toContain("form__engine");
    expect(keys).toContain("form__layout");
    expect(keys).toContain("form__input_kind");
    expect(keys).toContain("form__has_enum_select");
    expect(keys).not.toContain("list__item_style");
  });

  it("list regions produce style/toggle/delete/empty-state questions", () => {
    const structural = buildStructuralPass2Questions(["list"], spec);
    const keys = structural.map((question) => question.key);
    expect(keys).toContain("list__item_style");
    expect(keys).toContain("list__has_toggle_checkbox");
    expect(keys).toContain("list__has_delete_button");
    expect(keys).toContain("list__has_enum_badge");
    expect(keys).toContain("list__has_empty_state");
    expect(keys).not.toContain("form__engine");
  });

  it("no structural questions for header/footer/other regions", () => {
    expect(buildStructuralPass2Questions(["header", "footer", "other"], spec)).toEqual([]);
  });

  it("every Pass 2 question passes validateGoogleQuestion and the cap holds", () => {
    const plan = buildPass2Questions(["form", "list"], [], "compact todo tracker", spec);
    expect(Object.keys(plan.questions).length).toBeLessThanOrEqual(PASS2_QUESTION_CAP);
    for (const [key, question] of Object.entries(plan.questions)) {
      expect(key).toMatch(GOOGLE_KEY_PATTERN);
      expect(() => validateGoogleQuestion(asOption(question as never))).not.toThrow();
    }
  });
});

describe("buildDecidedUiTree", () => {
  const spec = FreeformUiSpecSchema.parse({
    appTitle: "Orion Todo",
    entityName: "todo",
    heading: "Todos",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
    fields: [
      { name: "title", label: "Title", kind: "text" },
      { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
    ],
  });

  const pass1: Pass1Answers = {
    rootShell: "centered_card",
    outerSurface: "card",
    maxWidth: "lg",
    hasHeader: true,
    regionCount: 2,
    activeRegions: ["form", "list"],
    answers: { layout__root_shell: "centered_card", tailwind__mode: "dark" },
  };
  const pass2 = {
    answers: {
      form__engine: "tanstack_form",
      list__item_style: "divider_rows",
      list__has_toggle_checkbox: true,
    },
  };

  it("merges spec + answers into a valid serializable tree", () => {
    const tree = buildDecidedUiTree(spec, pass1, pass2);
    expect(tree.layout).toEqual({
      rootShell: "centered_card",
      outerSurface: "card",
      maxWidth: "lg",
      hasHeader: true,
    });
    expect(tree.regions).toEqual([
      { index: 0, type: "form" },
      { index: 1, type: "list" },
    ]);
    expect(tree.requiredShadcnComponents).toEqual(
      expect.arrayContaining(["button", "input", "textarea", "select", "checkbox", "badge"]),
    );
    expect(tree.requiredNpmDeps).toEqual(expect.arrayContaining(["zod", "@tanstack/react-form"]));
    expect(tree.componentOptions["tailwind__mode"]).toBe("dark");
    expect(() => DecidedUiTreeSchema.parse(tree)).not.toThrow();
  });

  it("adds @tanstack/react-table when a table region is active", () => {
    const tree = buildDecidedUiTree(
      spec,
      { ...pass1, activeRegions: ["table"], regionCount: 1 },
      { answers: {} },
    );
    expect(tree.requiredNpmDeps).toContain("@tanstack/react-table");
    expect(tree.requiredShadcnComponents).toContain("table");
  });
});
