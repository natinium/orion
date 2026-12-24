import { describe, expect, it } from "vitest";
import type { UnifiedOption } from "../types";
import {
  GOOGLE_KEY_PATTERN,
  OTHER_OPTION_LABEL,
  serializeForAiSdkDecide,
  serializeForGoogleDecisions,
  serializeOptionsForAiSdkDecide,
  serializeOptionsForGoogleDecisions,
  toGoogleKey,
  validateGoogleQuestion,
} from "../google-contract";

function option(overrides: Partial<UnifiedOption> = {}): UnifiedOption {
  return {
    key: "shadcn__radius",
    library: "shadcn",
    libraryVersion: "4.24.1",
    category: "theme_layout",
    kind: "choice",
    instructions: "Corner radius scale for cards, inputs, and buttons.",
    criteria: { default: "default radius", none: "no radius" },
    defaultValue: "default",
    compilerSupported: true,
    ...overrides,
  };
}

describe("toGoogleKey", () => {
  it("maps dot-separated paths onto the __ separator", () => {
    expect(toGoogleKey("shadcn.radius")).toBe("shadcn__radius");
    expect(toGoogleKey("layout.hasHeader")).toBe("layout__hasHeader");
    expect(toGoogleKey("table.enableSorting")).toBe("table__enableSorting");
  });

  it("maps slashes and colons like dots", () => {
    expect(toGoogleKey("grammar/layout/root_shell")).toBe("grammar__layout__root_shell");
    expect(toGoogleKey("form:submit:label")).toBe("form__submit__label");
  });

  it("replaces forbidden symbols with underscores", () => {
    expect(toGoogleKey("weird key!")).toBe("weird_key");
    expect(toGoogleKey("   ")).toBe("option");
  });

  it("keeps valid keys untouched", () => {
    expect(toGoogleKey("already_valid-key1")).toBe("already_valid-key1");
  });

  it("deterministically truncates oversized keys with a hash suffix", () => {
    const long = "shadcn__".concat("segment_".repeat(20));
    const truncated = toGoogleKey(long);
    expect(truncated.length).toBe(64);
    expect(GOOGLE_KEY_PATTERN.test(truncated)).toBe(true);
    // Deterministic: identical input -> identical output.
    expect(toGoogleKey(long)).toBe(truncated);
    // Distinct inputs keep distinct suffixes (no silent collision).
    const other = toGoogleKey(`${long}_b`);
    expect(other).not.toBe(truncated);
  });

  it("always satisfies the google pattern", () => {
    for (const raw of ["a.b.c", "", "!!", "x".repeat(200), "camelCase.Path"]) {
      expect(GOOGLE_KEY_PATTERN.test(toGoogleKey(raw))).toBe(true);
    }
  });
});

describe("validateGoogleQuestion", () => {
  it("accepts a fully valid option", () => {
    expect(validateGoogleQuestion(option())).toBeUndefined();
  });

  it("rejects keys violating the pattern (dots, length, empty)", () => {
    expect(() => validateGoogleQuestion(option({ key: "shadcn.radius" }))).toThrowError(
      /key must match/,
    );
    expect(() => validateGoogleQuestion(option({ key: "" }))).toThrowError(/key must match/);
    expect(() => validateGoogleQuestion(option({ key: "k".repeat(65) }))).toThrowError(
      /key must match/,
    );
  });

  it("rejects keys embedding the forbidden catch-all", () => {
    expect(() =>
      validateGoogleQuestion(option({ key: "grammar__none_of_the_above_mode" })),
    ).toThrowError(/forbidden catch-all/);
  });

  it("rejects empty or oversized instructions", () => {
    expect(() => validateGoogleQuestion(option({ instructions: "   " }))).toThrowError(/non-empty/);
    expect(() => validateGoogleQuestion(option({ instructions: "x".repeat(2001) }))).toThrowError(
      /2000/,
    );
  });

  it("enforces positive phrasing in instructions", () => {
    expect(() =>
      validateGoogleQuestion(option({ instructions: "Do not use inline styles; pick tokens." })),
    ).toThrowError(/positive phrasing/);
    expect(() =>
      validateGoogleQuestion(option({ instructions: "Never guess flags; reflect them." })),
    ).toThrowError(/positive phrasing/);
    expect(
      validateGoogleQuestion(option({ instructions: "Pick token-based styling only." })),
    ).toBeUndefined();
    // Mid-sentence negation inside quoted upstream JSDoc is acceptable —
    // real library docs legitimately say "assets that don't change".
    expect(
      validateGoogleQuestion(
        option({
          instructions:
            "Decide whether assets are immutable: upstream docs say files that do not change get hashed.",
        }),
      ),
    ).toBeUndefined();
  });

  it("requires a label map with 2..255 entries for choice questions", () => {
    expect(() => validateGoogleQuestion(option({ criteria: undefined }))).toThrowError(/label map/);
    expect(() =>
      validateGoogleQuestion(option({ kind: "choice", criteria: ["only-one"] })),
    ).toThrowError(/label map/);
    expect(() => validateGoogleQuestion(option({ criteria: { a: "a" } }))).toThrowError(/2\.\.255/);
    const many = Object.fromEntries(
      Array.from({ length: 256 }, (_, index) => [`v${index}`, `value ${index}`]),
    );
    expect(() => validateGoogleQuestion(option({ criteria: many }))).toThrowError(/2\.\.255/);
    const ok255 = Object.fromEntries(
      Array.from({ length: 255 }, (_, index) => [`v${index}`, `value ${index}`]),
    );
    expect(validateGoogleQuestion(option({ criteria: ok255 }))).toBeUndefined();
  });

  it("rejects the none_of_the_above label in favor of other", () => {
    expect(() =>
      validateGoogleQuestion(option({ criteria: { a: "a", none_of_the_above: "nothing" } })),
    ).toThrowError(/none_of_the_above/);
    expect(
      validateGoogleQuestion(
        option({ criteria: { a: "a", [OTHER_OPTION_LABEL]: "anything else" } }),
      ),
    ).toBeUndefined();
  });

  it("rejects option labels longer than 128 chars", () => {
    const longLabel = "x".repeat(129);
    expect(() =>
      validateGoogleQuestion(option({ criteria: { a: "a", [longLabel]: "long" } })),
    ).toThrowError(/128/);
  });

  it("requires 2..255 score levels", () => {
    expect(() =>
      validateGoogleQuestion(option({ kind: "score", criteria: undefined })),
    ).toThrowError(/2\.\.255/);
    expect(() => validateGoogleQuestion(option({ kind: "score", criteria: ["1"] }))).toThrowError(
      /2\.\.255/,
    );
    expect(
      validateGoogleQuestion(option({ kind: "score", criteria: ["1", "2", "3"] })),
    ).toBeUndefined();
  });

  it("accepts boolean questions with optional criteria", () => {
    expect(
      validateGoogleQuestion(option({ kind: "boolean", criteria: undefined })),
    ).toBeUndefined();
    expect(
      validateGoogleQuestion(option({ kind: "boolean", criteria: { true: "on", false: "off" } })),
    ).toBeUndefined();
  });
});

describe("serialization", () => {
  it("serializes boolean questions as google noul", () => {
    const google = serializeForGoogleDecisions(option({ kind: "boolean", criteria: undefined }));
    expect(google.type).toBe("noul");
    expect(google.criteria).toBeUndefined();
  });

  it("serializes choice questions with criteria for google", () => {
    const google = serializeForGoogleDecisions(option());
    expect(google.type).toBe("choice");
    expect(google.criteria).toEqual({ default: "default radius", none: "no radius" });
  });

  it("keeps the boolean kind + defaultValue for the AI SDK surface", () => {
    const aiSdk = serializeForAiSdkDecide(option({ kind: "boolean", criteria: undefined }));
    expect(aiSdk.type).toBe("boolean");
    expect(aiSdk.defaultValue).toBe("default");
  });

  it("bulk-serializes and validates every option", () => {
    const list = [
      option(),
      option({ key: "tailwind__mode", kind: "boolean", criteria: undefined }),
    ];
    expect(serializeOptionsForGoogleDecisions(list)).toHaveLength(2);
    expect(serializeOptionsForAiSdkDecide(list)).toHaveLength(2);
  });

  it("refuses to serialize invalid options", () => {
    expect(() => serializeForGoogleDecisions(option({ key: "bad.key" }))).toThrowError(
      /key must match/,
    );
    expect(() => serializeOptionsForGoogleDecisions([option({ key: "bad.key" })])).toThrowError();
  });
});

describe("score contract edges", () => {
  it("rejects a score option whose criteria are missing entirely", () => {
    const scoreOption: UnifiedOption = {
      key: "grammar__unscaled",
      library: "grammar",
      libraryVersion: "grammar",
      category: "region_form",
      kind: "score",
      instructions: "Score the unscaled attribute on its reflected bounded scale.",
      criteria: undefined,
      defaultValue: 0,
      compilerSupported: true,
    };
    expect(() => validateGoogleQuestion(scoreOption)).toThrowError(/score needs/);
  });
});
