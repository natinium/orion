import { describe, expect, it } from "vitest";
import { createClackPrompts, createPromptOverwrite } from "../prompts";
import { isNodeVersionAtLeast } from "../version";
import { makeIo } from "./agent-context.test";

/** Minimal fake of the clack prompt module surface used by createClackPrompts. */
function fakeClack(answers: unknown[]) {
  let index = 0;
  const next = () => answers[index++];
  return {
    confirm: async () => next(),
    isCancel: (value: unknown): boolean => value === null || value === undefined,
    select: async () => next(),
    text: async () => next(),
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
