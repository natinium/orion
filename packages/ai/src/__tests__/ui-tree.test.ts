import { describe, expect, it } from "vitest";
import { FreeformUiSpecSchema } from "../extract/freeform-extractor";
import {
  RESERVED_ITEM_FIELD_NAMES,
  buildDecidedUiTree,
  dedupeReservedItemFields,
} from "../loop/ui-tree";

/**
 * Task 10E STEP 1 — reserved built-in item fields (id/title/done/createdAt)
 * are deduplicated case-insensitively out of spec.fields before the tree is
 * built, so the emitted Item type can never carry a duplicate property
 * (TS2300/TS1117). Also: a spec with ZERO extra fields is now valid — the
 * built-in title alone drives the form/display.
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
