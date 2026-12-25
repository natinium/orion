import { describe, expect, it } from "vitest";
import { GOOGLE_KEY_PATTERN, validateGoogleQuestion } from "@orionstack/adapters";
import {
  buildScaffoldQuestionMap,
  buildScaffoldQuestions,
  DEFAULT_SCAFFOLD_DECISIONS,
  scaffoldDecisionsFromAnswers,
  SCAFFOLD_PACKAGE_MANAGERS,
} from "../scaffold/scaffold-grammar";

/**
 * Scaffold decision grammar (Task 10D STEP 1): the decision model fills in
 * the decidable official create-next-app flags; every question passes the
 * Google contract; unknown answers clamp to the documented defaults.
 */

describe("scaffold grammar", () => {
  it("asks exactly the three decidable create-next-app flags", () => {
    const questions = buildScaffoldQuestions();
    expect(questions.map((question) => question.key)).toEqual([
      "scaffold__package_manager",
      "scaffold__react_compiler",
      "scaffold__git",
    ]);
  });

  it("every question passes the Google contract", () => {
    for (const [key, question] of Object.entries(buildScaffoldQuestionMap())) {
      expect(key).toMatch(GOOGLE_KEY_PATTERN);
      expect(() =>
        validateGoogleQuestion({
          key,
          library: "grammar",
          libraryVersion: "grammar",
          category: "page_structure",
          kind: question.type,
          instructions: question.instructions,
          ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
          defaultValue: null,
          compilerSupported: true,
        } as Parameters<typeof validateGoogleQuestion>[0]),
      ).not.toThrow();
    }
  });

  it("maps real decision answers to typed scaffold decisions", () => {
    const decisions = scaffoldDecisionsFromAnswers({
      scaffold__package_manager: { type: "choice", choice: "npm" },
      scaffold__react_compiler: { type: "boolean", probability: 0.9 },
      scaffold__git: { type: "boolean", probability: 0.2 },
    });
    expect(decisions).toEqual({
      packageManager: "npm",
      reactCompiler: true,
      git: false,
      source: "decision-model",
    });
  });

  it("clamps unknown answers to the documented defaults", () => {
    expect(scaffoldDecisionsFromAnswers({})).toEqual({
      ...DEFAULT_SCAFFOLD_DECISIONS,
      source: "decision-model",
    });
    const deno = scaffoldDecisionsFromAnswers({
      scaffold__package_manager: { type: "choice", choice: "deno" },
    });
    expect(SCAFFOLD_PACKAGE_MANAGERS).not.toContain("deno");
    expect(deno.packageManager).toBe("pnpm");
  });
});
