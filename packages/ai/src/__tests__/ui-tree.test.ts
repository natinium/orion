import { describe, expect, it } from "vitest";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";
import {
  DEFAULT_PRIORITY_FIELD,
  RESERVED_ITEM_FIELD_NAMES,
  buildDecidedUiTree,
  dedupeReservedItemFields,
  optionBool,
  optionChoice,
  synthesizeUiSpecFields,
} from "../loop/ui-tree";

/**
 * Task 10E STEP 1 — reserved built-in item fields (id/title/done/createdAt)
 * are deduplicated case-insensitively out of spec.fields before the tree is
 * built, so the emitted Item type can never carry a duplicate property
 * (TS2300/TS1117). Also: a spec with ZERO extra fields is now valid — the
 * built-in title alone drives the form/display.
 *
 * Task 10F STEP 1 — decided component flags are read through the canonical
 * wrapper-aware readers (`optionBool`/`optionChoice`), and a decided
 * priority/enum badge synthesizes the standard `priority` field when the
 * extracted spec carries no enum field, so `badge` + `checkbox` are ALWAYS
 * wired (installed + imported + rendered) exactly as `gemini-decision-2`
 * decided them.
 */

describe("dedupeReservedItemFields", () => {
  it("drops reserved names case-insensitively and keeps extras in order", () => {
    expect(RESERVED_ITEM_FIELD_NAMES.has("id")).toBe(true);
    expect(RESERVED_ITEM_FIELD_NAMES.has("title")).toBe(true);
    expect(RESERVED_ITEM_FIELD_NAMES.has("done")).toBe(true);
    expect(RESERVED_ITEM_FIELD_NAMES.has("createdat")).toBe(true);

    const fields = [
      { name: "priority", label: "Priority" },
      { name: "Title", label: "built-in collision" },
      { name: "DONE", label: "built-in collision" },
      { name: "createdAt", label: "built-in collision" },
      { name: "notes", label: "Notes" },
      { name: "priority", label: "duplicate" },
      { name: "ID", label: "built-in collision" },
    ];
    const kept = dedupeReservedItemFields(fields);
    expect(kept.map((field) => field.name)).toEqual(["priority", "notes"]);
  });

  it("keeps everything when nothing collides", () => {
    const fields = [
      { name: "a", label: "A" },
      { name: "b_2", label: "B" },
    ];
    expect(dedupeReservedItemFields(fields)).toHaveLength(2);
  });
});

describe("buildDecidedUiTree — reserved-field handling", () => {
  const SPEC_BASE = {
    appTitle: "Orion Todo",
    entityName: "todo",
    heading: "Todos",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
  };
  const PASS1 = {
    rootShell: "centered_card",
    outerSurface: "card",
    maxWidth: "lg",
    hasHeader: true,
    activeRegions: ["form", "list"],
    answers: {},
  } as const;

  it("strips title/done/id/createdAt (and case variants) from tree.fields", () => {
    const spec = FreeformUiSpecSchema.parse({
      ...SPEC_BASE,
      fields: [
        { name: "title", label: "Title", kind: "text" },
        { name: "done", label: "Done", kind: "boolean" },
        { name: "title", label: "Title dup", kind: "text" },
        { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "high"] },
      ],
    });
    const tree = buildDecidedUiTree(spec, PASS1, { answers: {} });
    expect(tree.fields.map((field) => field.name)).toEqual(["priority"]);
  });

  it("accepts a zero-extra-fields spec (built-in title only)", () => {
    const spec = FreeformUiSpecSchema.parse({ ...SPEC_BASE, fields: [] });
    const tree = buildDecidedUiTree(spec, PASS1, { answers: {} });
    expect(tree.fields).toEqual([]);
    // The shadcn derivation must not crash on the empty set.
    expect(tree.requiredShadcnComponents).toContain("button");
  });

  it("derives components from the DEDUPED field set (no phantom checkbox)", () => {
    // A spec whose ONLY boolean field is the reserved `done` must not derive
    // a checkbox from it — done is built-in item state, not a form input.
    const spec = FreeformUiSpecSchema.parse({
      ...SPEC_BASE,
      fields: [{ name: "done", label: "Done", kind: "boolean" }],
    });
    const tree = buildDecidedUiTree(spec, PASS1, { answers: {} });
    expect(tree.fields).toEqual([]);
    expect(tree.requiredShadcnComponents).not.toContain("checkbox");
  });
});

describe("optionBool / optionChoice — canonical wrapper-aware readers (Task 10F STEP 1)", () => {
  it("reads RAW decision wrappers ({probability}/{choice}) as values", () => {
    const answers: Record<string, unknown> = {
      list__has_toggle_checkbox: { probability: 0.949 },
      list__has_priority_badges: { probability: 0.986 },
      form__engine: { choice: "tanstack_form" },
      off: { probability: 0.1 },
    };
    expect(optionBool(answers, "list__has_toggle_checkbox")).toBe(true);
    expect(optionBool(answers, "list__has_priority_badges")).toBe(true);
    expect(optionBool(answers, "off")).toBe(false);
    expect(optionBool(answers, "missing")).toBe(false);
    expect(optionChoice(answers, "form__engine")).toBe("tanstack_form");
    expect(optionChoice(answers, "missing", "react_state")).toBe("react_state");
  });

  it("also reads bare booleans/strings (hand-written specs and tests)", () => {
    const answers: Record<string, unknown> = {
      list__has_toggle_checkbox: true,
      list__has_delete_button: false,
      form__engine: "react_state",
    };
    expect(optionBool(answers, "list__has_toggle_checkbox")).toBe(true);
    expect(optionBool(answers, "list__has_delete_button")).toBe(false);
    expect(optionChoice(answers, "form__engine")).toBe("react_state");
  });
});

describe("synthesizeUiSpecFields — decided badges without an extracted enum field (Task 10F STEP 1)", () => {
  const SPEC_BASE = {
    appTitle: "Orion Todo",
    entityName: "todo",
    heading: "Todos",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
  };

  it("synthesizes the standard priority field when badges are decided (raw wrapper)", () => {
    const spec = FreeformUiSpecSchema.parse({ ...SPEC_BASE, fields: [] });
    const effective = synthesizeUiSpecFields(spec, {
      list__has_priority_badges: { probability: 0.986 },
    });
    expect(effective.fields).toEqual([DEFAULT_PRIORITY_FIELD]);
    expect(effective.fields[0]?.enumValues).toEqual(["low", "medium", "high"]);
  });

  it("is idempotent: an existing enum field wins", () => {
    const spec = FreeformUiSpecSchema.parse({
      ...SPEC_BASE,
      fields: [{ name: "status", label: "Status", kind: "enum", enumValues: ["open"] }],
    });
    const effective = synthesizeUiSpecFields(spec, {
      list__has_priority_badges: { probability: 0.9 },
    });
    expect(effective).toBe(spec);
  });

  it("never duplicates the priority name (text priority stays untouched)", () => {
    const spec = FreeformUiSpecSchema.parse({
      ...SPEC_BASE,
      fields: [{ name: "priority", label: "Priority", kind: "text" }],
    });
    const effective = synthesizeUiSpecFields(spec, {
      list__has_priority_badges: { probability: 0.9 },
    });
    expect(effective.fields).toHaveLength(1);
    expect(effective.fields[0]?.kind).toBe("text");
  });

  it("does nothing when badges are not decided", () => {
    const spec = FreeformUiSpecSchema.parse({ ...SPEC_BASE, fields: [] });
    expect(synthesizeUiSpecFields(spec, {})).toBe(spec);
    expect(synthesizeUiSpecFields(spec, { list__has_priority_badges: { probability: 0.2 } })).toBe(
      spec,
    );
  });

  it("fires on the Pass-2 enum_badge flag too", () => {
    const spec = FreeformUiSpecSchema.parse({ ...SPEC_BASE, fields: [] });
    const effective = synthesizeUiSpecFields(spec, {
      list__has_enum_badge: { probability: 0.87 },
    });
    expect(effective.fields.map((field) => field.name)).toEqual(["priority"]);
  });
});

describe("buildDecidedUiTree — Task 10F STEP 1 acceptance (badge + checkbox wiring)", () => {
  // THE live Round 2 shape: minimal spec (fields: []) + gemini-decision-2's
  // RAW wrapper answers (priority badges 0.986, toggle checkbox 0.949).
  const MINIMAL_SPEC = FreeformUiSpecSchema.parse({
    appTitle: "Orion Todo",
    entityName: "todo",
    heading: "Todos",
    inputPlaceholder: "Add a todo",
    submitLabel: "Add",
    emptyStateText: "Nothing here yet.",
    fields: [],
  });
  const RAW_PASS1 = {
    rootShell: "centered_card",
    outerSurface: "card",
    maxWidth: "lg",
    hasHeader: true,
    activeRegions: ["form", "list"],
    answers: {
      layout__has_input_form: { probability: 0.984 },
      layout__has_filter_tabs: { probability: 0.988 },
      layout__primary_display: { choice: "checklist" },
      list__has_priority_badges: { probability: 0.986 },
      tailwind__radius: { choice: "0.625rem" },
    },
  } as const;
  const RAW_PASS2 = {
    answers: {
      form__engine: { choice: "react_state" },
      form__input_kind: { choice: "input" },
      form__has_enum_select: { probability: 0.9 },
      list__has_toggle_checkbox: { probability: 0.949 },
      list__has_delete_button: { probability: 0.9 },
      list__has_enum_badge: { probability: 0.87 },
      list__has_empty_state: { probability: 0.9 },
    },
  } as const;

  it("installs badge + checkbox from RAW wrapper decisions on a minimal spec", () => {
    const tree = buildDecidedUiTree(MINIMAL_SPEC, RAW_PASS1, RAW_PASS2);
    // The decided-but-unextracted badge synthesizes the priority field…
    expect(tree.fields.map((field) => field.name)).toEqual(["priority"]);
    expect(tree.fields[0]).toMatchObject({
      kind: "enum",
      enumValues: ["low", "medium", "high"],
    });
    // …and BOTH decided components reach the install set.
    expect(tree.requiredShadcnComponents).toContain("badge");
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    // The decided radius choice reaches themeTokens through the wrapper too.
    expect(tree.themeTokens["--radius"]).toBe("0.625rem");
  });

  it("wires checkbox for a bare-boolean toggle decision (regression parity)", () => {
    const tree = buildDecidedUiTree(
      MINIMAL_SPEC,
      {
        ...RAW_PASS1,
        answers: { ...RAW_PASS1.answers, list__has_priority_badges: false },
      },
      {
        answers: {
          ...RAW_PASS2.answers,
          list__has_toggle_checkbox: true,
          list__has_enum_badge: false,
        },
      },
    );
    expect(tree.fields).toEqual([]);
    expect(tree.requiredShadcnComponents).toContain("checkbox");
    expect(tree.requiredShadcnComponents).not.toContain("badge");
  });

  it("adds the tanstack_form dependency when the RAW choice wrapper picked it", () => {
    const tree = buildDecidedUiTree(MINIMAL_SPEC, RAW_PASS1, {
      answers: { ...RAW_PASS2.answers, form__engine: { choice: "tanstack_form" } },
    });
    expect(tree.requiredNpmDeps).toContain("@tanstack/react-form");
  });
});
