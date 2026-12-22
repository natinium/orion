import { describe, expect, it } from "vitest";
import { createClackPrompts, createPromptOverwrite } from "../prompts";
import { parseFields } from "../internal/fields";
import { isNodeVersionAtLeast } from "../version";
import { OrionError, EXIT_CODES } from "@orionstack/core";
import { makeIo } from "./agent-context.test";

describe("parseFields grammar", () => {
  it("parses the full spec example with enum values", () => {
    expect(parseFields("title:text,amountCents:integer,status:enum(open|paid)")).toEqual([
      { name: "title", required: true, type: "text" },
      { name: "amountCents", required: true, type: "integer" },
      { enumValues: ["open", "paid"], name: "status", required: true, type: "enum" },
    ]);
  });

  it("supports optional markers, booleans, timestamps, and whitespace", () => {
    expect(parseFields(" nickname:text? , done:boolean, dueAt:timestamp ")).toEqual([
      { name: "nickname", required: false, type: "text" },
      { name: "done", required: true, type: "boolean" },
      { name: "dueAt", required: true, type: "timestamp" },
    ]);
  });

  it("returns [] for missing or blank specs", () => {
    expect(parseFields(undefined)).toEqual([]);
    expect(parseFields("")).toEqual([]);
    expect(parseFields("  ,  ")).toEqual([]);
  });

  it("rejects enum fields without values", () => {
    expect(() => parseFields("status:enum")).toThrow(OrionError);
    expect(() => parseFields("status:enum()")).toThrow(/declare values/);
  });

  it("rejects unknown types, bad names, and stray value lists", () => {
    expect(() => parseFields("x:varchar")).toThrow(/unknown type/);
    expect(() => parseFields("2cool:text")).toThrow(/snake_case or camelCase/);
    expect(() => parseFields("amount:integer(2)")).toThrow(/only enum fields/);
    expect(() => parseFields("justname")).toThrow(/missing ':<type>'/);
  });

  it("exit codes on grammar errors are caller-fixable (2)", () => {
    try {
      parseFields("x:varchar");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(OrionError);
      expect((error as OrionError).exitCode).toBe(EXIT_CODES.VALIDATION_OR_MISSING_FLAGS);
    }
  });
});

/** Minimal fake of @clack/prompts for the wrapper tests. */
function fakeClack(responses: unknown[]) {
  const cancel = Symbol("clack:cancel");
  const queue = [...responses];
  return {
    cancel,
    confirm: async (): Promise<boolean | symbol> => {
      const value = queue.shift();
      return (value ?? cancel) as boolean | symbol;
    },
    isCancel: (value: unknown): boolean => value === cancel,
    select: async (): Promise<string | symbol> => {
      const value = queue.shift();
      return (value ?? cancel) as string | symbol;
    },
    text: async (): Promise<string | symbol> => {
      const value = queue.shift();
      return (value ?? cancel) as string | symbol;
    },
  };
}

describe("createClackPrompts (injectable clack)", () => {
  it("maps normal answers to values", async () => {
    const prompts = createClackPrompts(fakeClack([true, "libsql"]) as never);
    await expect(prompts.confirm("Proceed?")).resolves.toBe(true);
    await expect(prompts.text("Name")).resolves.toBe("libsql");
  });

  it("maps clack cancel symbols to null on every prompt kind", async () => {
    const prompts = createClackPrompts(fakeClack([]) as never);
    await expect(prompts.confirm("Proceed?")).resolves.toBeNull();
    await expect(prompts.select("Pick", [{ label: "A", value: "a" }])).resolves.toBeNull();
    await expect(prompts.text("Name")).resolves.toBeNull();
  });
});

describe("createPromptOverwrite", () => {
  it("maps decisions verbatim and prints the diff to stderr first", async () => {
    const io = makeIo({}, true);
    const prompts = createClackPrompts(fakeClack(["overwrite", "skip", null]) as never);
    const prompt = createPromptOverwrite(prompts, io);
    await expect(prompt("src/a.ts", "-old\n+new")).resolves.toBe("overwrite");
    expect(io.err()).toContain("proposed diff: src/a.ts");
    await expect(prompt("src/b.ts", "")).resolves.toBe("skip");
    // Null decision (Ctrl-C) is treated as abort.
    await expect(prompt("src/c.ts", "+x")).resolves.toBe("abort");
  });

  it("never writes prompts to stdout", async () => {
    const io = makeIo({}, true);
    const prompts = createClackPrompts(fakeClack(["abort"]) as never);
    await createPromptOverwrite(prompts, io)("f.ts", "+d");
    expect(io.out()).toBe("");
  });
});

describe("version helpers", () => {
  it("keeps the 22.12.0 floor comparator honest", () => {
    expect(isNodeVersionAtLeast("22.12.1", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("22.12.0", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("22.12", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("22.13.0", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("23.0.0", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("22.9.9", [22, 12, 0])).toBe(false);
  });
});
