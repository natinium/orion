import { describe, expect, it } from "vitest";
import { z } from "zod";
import { answersToTypedObject, zodSchemaToOptions } from "../adapters/zod-reflector";

const GrammarSchema = z.object({
  root_shell: z
    .enum(["centered_card", "top_stack", "split_panel", "sidebar"])
    .describe("Overall page shell the composed UI lives in."),
  outer_surface: z.enum(["card", "bordered_panel", "plain"]),
  has_header: z.boolean(),
  item_limit: z.number().min(1).max(10),
});

describe("zodSchemaToOptions", () => {
  it("reflects enums as choice questions with schema descriptions", () => {
    const options = zodSchemaToOptions(GrammarSchema, {
      category: "page_structure",
      prefix: "layout",
    });
    const shell = options.find((option) => option.key === "layout__root_shell");
    expect(shell).toBeDefined();
    expect(shell?.kind).toBe("choice");
    expect(shell?.instructions).toContain("Overall page shell");
    expect(Object.keys(shell?.criteria ?? {})).toEqual([
      "centered_card",
      "top_stack",
      "split_panel",
      "sidebar",
    ]);
    expect(shell?.compilerSupported).toBe(true);
  });

  it("reflects booleans with fallback instructions", () => {
    const options = zodSchemaToOptions(GrammarSchema, {
      category: "page_structure",
      prefix: "layout",
    });
    const header = options.find((option) => option.key === "layout__has_header");
    expect(header?.kind).toBe("boolean");
    expect(header?.defaultValue).toBe(false);
    expect(header?.instructions).toContain("layout.has_header");
  });

  it("reflects bounded numbers as score questions across the full level range", () => {
    const options = zodSchemaToOptions(GrammarSchema, {
      category: "page_structure",
      prefix: "layout",
    });
    const limit = options.find((option) => option.key === "layout__item_limit");
    expect(limit?.kind).toBe("score");
    expect(limit?.criteria ?? []).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  });

  it("ignores unbounded numbers instead of inventing a scale", () => {
    const schema = z.object({ free: z.number() });
    const options = zodSchemaToOptions(schema, { category: "page_structure" });
    expect(options).toHaveLength(0);
  });

  it("honors the supportedKeys dead-option shield", () => {
    const options = zodSchemaToOptions(GrammarSchema, {
      category: "page_structure",
      prefix: "layout",
      supportedKeys: ["layout__root_shell"],
    });
    expect(options).toHaveLength(1);
    expect(options[0]?.key).toBe("layout__root_shell");
  });

  it("reflects nested objects with joined __ paths", () => {
    const nested = z.object({
      form: z.object({ engine: z.enum(["react_state", "tanstack_form"]) }),
    });
    const options = zodSchemaToOptions(nested, { category: "region_form", prefix: "ui" });
    expect(options[0]?.key).toBe("ui__form__engine");
  });
});

describe("answersToTypedObject", () => {
  it("unflattens answers and validates them through the schema", () => {
    const typed = answersToTypedObject(
      GrammarSchema,
      {
        layout__root_shell: "centered_card",
        layout__outer_surface: "card",
        layout__has_header: true,
        layout__item_limit: 5,
      },
      "layout",
    );
    expect(typed).toEqual({
      root_shell: "centered_card",
      outer_surface: "card",
      has_header: true,
      item_limit: 5,
    });
  });

  it("rejects invalid answers loudly via schema.parse", () => {
    expect(() =>
      answersToTypedObject(
        GrammarSchema,
        {
          layout__root_shell: "hoverboard",
          layout__outer_surface: "card",
          layout__has_header: true,
          layout__item_limit: 5,
        },
        "layout",
      ),
    ).toThrowError();
  });

  it("drops answers for unknown keys instead of leaking them", () => {
    const typed = answersToTypedObject(
      GrammarSchema,
      {
        layout__root_shell: "top_stack",
        layout__outer_surface: "plain",
        layout__has_header: false,
        layout__item_limit: 3,
        layout__mystery: "noise",
      },
      "layout",
    );
    expect(JSON.stringify(typed)).not.toContain("mystery");
  });

  it("round-trips zodSchemaToOptions output", () => {
    const options = zodSchemaToOptions(GrammarSchema, {
      category: "page_structure",
      prefix: "layout",
    });
    const answers = Object.fromEntries(options.map((option) => [option.key, option.defaultValue]));
    const typed = answersToTypedObject(GrammarSchema, answers, "layout");
    expect(typed.root_shell).toBe("centered_card");
    expect(typed.item_limit).toBe(1);
  });
});

describe("zod reflection edges", () => {
  it("ignores defaulted string leaves (non-decidable)", () => {
    const schema = z.object({ label: z.string().default("todo") });
    const options = zodSchemaToOptions(schema, { category: "page_structure" });
    expect(options).toEqual([]);
  });

  it("reflects optional and nullable boolean wrappers", () => {
    const schema = z.object({
      pinned: z.boolean().optional(),
      archived: z.boolean().nullable(),
    });
    const options = zodSchemaToOptions(schema, { category: "page_structure" });
    expect(options.map((option) => option.key)).toEqual(["pinned", "archived"]);
    expect(options.every((option) => option.kind === "boolean")).toBe(true);
  });

  it("ignores unbounded numbers (no reflected score)", () => {
    const schema = z.object({ weight: z.number() });
    const options = zodSchemaToOptions(schema, { category: "region_form" });
    expect(options).toEqual([]);
  });

  it("ignores bounded numbers whose step count exceeds the score cap", () => {
    const schema = z.object({ huge: z.number().gt(0).lt(400) });
    const options = zodSchemaToOptions(schema, { category: "region_form" });
    expect(options).toEqual([]);
  });

  it("derives keys from the schema path alone when no prefix is given", () => {
    const schema = z.object({ compact: z.enum(["on", "off"]) });
    const options = zodSchemaToOptions(schema, { category: "theme_layout" });
    expect(options[0]?.key).toBe("compact");
  });

  it("falls back to schema defaults for unanswered paths", () => {
    const schema = z.object({
      starred: z.boolean().default(false),
      required: z.boolean(),
    });
    const parsed = answersToTypedObject(schema, { required: true });
    expect(parsed).toEqual({ starred: false, required: true });
  });

  it("unflattens sibling answers into one shared nested object", () => {
    const schema = z.object({
      group: z.object({ first: z.boolean(), second: z.boolean() }),
    });
    const parsed = answersToTypedObject(schema, {
      group__first: true,
      group__second: false,
    });
    expect(parsed).toEqual({ group: { first: true, second: false } });
  });
});
