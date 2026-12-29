import { describe, expect, it } from "vitest";
import {
  candidatesToQuestions,
  catalogQuestionKey,
  loadShadcnCatalog,
  narrowShadcnCatalog,
  SHADCN_CATALOG_ANCHORS,
} from "../adapters/shadcn-catalog";
import { validateGoogleQuestion } from "../google-contract";
import type { UnifiedOption } from "../types";

/** Converts one question into a UnifiedOption-shaped object for validation. */
function asUnifiedOption(question: { key: string; instructions: string }): UnifiedOption {
  return {
    key: question.key,
    library: "shadcn",
    libraryVersion: "4.24.1",
    category: "page_structure",
    kind: "boolean",
    instructions: question.instructions,
    defaultValue: false,
    compilerSupported: true,
  } as unknown as UnifiedOption;
}

describe("shadcn catalog snapshot (Task 11C STEP 1)", () => {
  const catalog = loadShadcnCatalog();

  it("carries the real upstream catalog (>= 45 items, offline-deterministic)", () => {
    expect(catalog.items.length).toBeGreaterThanOrEqual(45);
    const names = catalog.items.map((item) => item.name);
    for (const required of [
      "accordion",
      "alert",
      "avatar",
      "badge",
      "breadcrumb",
      "button",
      "calendar",
      "card",
      "chart",
      "checkbox",
      "command",
      "dialog",
      "drawer",
      "dropdown-menu",
      "input",
      "input-otp",
      "pagination",
      "popover",
      "progress",
      "radio-group",
      "select",
      "separator",
      "sheet",
      "sidebar",
      "skeleton",
      "slider",
      "sonner",
      "switch",
      "table",
      "tabs",
      "textarea",
      "tooltip",
    ]) {
      expect(names).toContain(required);
    }
    // Every item carries description/category/tags.
    for (const item of catalog.items) {
      expect(item.description.length).toBeGreaterThan(40);
      expect(item.category.length).toBeGreaterThan(3);
      expect(item.tags.length).toBeGreaterThan(0);
    }
  });

  it("every generated key passes the Google key contract", () => {
    for (const item of catalog.items) {
      expect(catalogQuestionKey(item.name)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    }
  });

  it("narrows a TODO prompt to the right candidate set", () => {
    const candidates = narrowShadcnCatalog({
      prompt:
        "a minimal dark todo checklist app with priority badges, status filter tabs, and task toggles",
    });
    const names = candidates.map((candidate) => candidate.name);
    for (const expected of ["badge", "tabs", "checkbox", "input", "button", "card", "select"]) {
      expect(names).toContain(expected);
    }
    // Anchors always ride along; the cap holds.
    expect(names).toContain("card");
    expect(candidates.length).toBeLessThanOrEqual(35);
    expect(candidates.filter((candidate) => candidate.anchor).length).toBe(
      SHADCN_CATALOG_ANCHORS.length,
    );
  });

  it("narrows a HOTEL BOOKING prompt to calendar/dialog surfaces", () => {
    const candidates = narrowShadcnCatalog({
      prompt:
        "a hotel room booking tracker with a reservation date calendar, booking detail dialogs, and status selects",
    });
    const names = candidates.map((candidate) => candidate.name);
    for (const expected of ["calendar", "dialog", "select", "card", "badge", "button"]) {
      expect(names).toContain(expected);
    }
  });

  it("narrows an ANALYTICS DASHBOARD prompt to chart/table/sidebar surfaces", () => {
    const candidates = narrowShadcnCatalog({
      prompt:
        "an analytics dashboard with metric charts, a sortable data table, a sidebar navigation, and tabbed views",
    });
    const names = candidates.map((candidate) => candidate.name);
    for (const expected of ["chart", "table", "card", "sidebar", "tabs", "badge"]) {
      expect(names).toContain(expected);
    }
  });

  it("caps the candidate set at maxComponents even for huge catalogs", () => {
    const candidates = narrowShadcnCatalog({
      prompt: "everything app with all components",
      maxComponents: 12,
    });
    expect(candidates.length).toBeLessThanOrEqual(12);
  });

  it("converts candidates into Google-contract-valid boolean questions", () => {
    const candidates = narrowShadcnCatalog({
      prompt: "todo checklist with badges and filters",
    });
    const questions = candidatesToQuestions(candidates);
    expect(questions.length).toBe(candidates.length);
    for (const question of questions) {
      expect(question.kind).toBe("boolean");
      expect(question.instructions).toContain("shadcn");
      // The generated UnifiedOption view must pass the FULL validator.
      expect(() => validateGoogleQuestion(asUnifiedOption(question))).not.toThrow();
    }
  });

  it("produces an empty ranked list gracefully for an empty prompt (anchors only)", () => {
    const candidates = narrowShadcnCatalog({ prompt: "" });
    expect(candidates.length).toBe(SHADCN_CATALOG_ANCHORS.length);
    expect(candidates.every((candidate) => candidate.anchor)).toBe(true);
  });
});
