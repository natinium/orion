import { describe, expect, it } from "vitest";
import type { UnifiedOption } from "@orionstack/adapters";
import { EXIT_GOODBYE, HarnessKernel, SLASH_COMMANDS, type KernelEvent } from "../kernel";

function option(key: string, instructions: string): UnifiedOption {
  return {
    key,
    library: "shadcn",
    libraryVersion: "4.24.1",
    category: "theme_layout",
    kind: "choice",
    instructions,
    criteria: { a: "a value", b: "b value" },
    defaultValue: "a",
    compilerSupported: true,
  };
}

describe("HarnessKernel", () => {
  it("keeps the stable identity + goodbye contract", () => {
    expect(EXIT_GOODBYE).toBe("Orion session closed. Ship something great.");
    expect(SLASH_COMMANDS.map((entry) => entry.command)).toContain("/help");
    expect(SLASH_COMMANDS.map((entry) => entry.command)).toContain("/search <query>");
  });

  it("starts in PLAN mode and emits a mode event on switch", async () => {
    const emitted: KernelEvent[] = [];
    const kernel = new HarnessKernel((event) => emitted.push(event));
    expect(kernel.currentMode).toBe("PLAN");
    kernel.setMode("BUILD");
    expect(kernel.currentMode).toBe("BUILD");
    expect(emitted).toEqual([{ kind: "mode", mode: "BUILD" }]);
    expect(kernel.transcript).toContainEqual({ kind: "mode", mode: "BUILD" });
  });

  it("routes /help with the full command list", async () => {
    const kernel = new HarnessKernel();
    const result = (await kernel.handle("/help")) as { command: string }[];
    expect(result.length).toBe(SLASH_COMMANDS.length);
    expect(kernel.transcript.some((event) => event.kind === "info")).toBe(true);
  });

  it("reports provider readiness and the 10B decision-loop gate on /status", async () => {
    const kernel = new HarnessKernel(undefined, {
      env: { GOOGLE_GENERATIVE_AI_API_KEY: "key" },
    });
    const payload = (await kernel.handle("/status")) as {
      mode: string;
      provider: { google: boolean; legacyNative: boolean; adapter: boolean };
      decisionLoop: string;
    };
    expect(payload.mode).toBe("PLAN");
    expect(payload.provider.google).toBe(true);
    expect(payload.provider.legacyNative).toBe(false);
    expect(payload.provider.adapter).toBe(false);
    expect(payload.decisionLoop).toContain("Task 10B");
  });

  it("searches the injected option registry deterministically", async () => {
    const kernel = new HarnessKernel(undefined, {
      options: [
        option("shadcn__button_variant", "Visual variant of the generated shadcn Button."),
        option("tailwind__mode", "Surface color mode for the generated UI."),
      ],
    });
    const payload = (await kernel.handle("/search button variant")) as {
      hits: { key: string }[];
      narrowed: { options: unknown[] };
    };
    expect(payload.hits[0]?.key).toBe("shadcn__button_variant");
    expect(payload.narrowed.options.length).toBe(2);
  });

  it("rejects /search without arguments with exit-code 2 semantics", async () => {
    const kernel = new HarnessKernel();
    await expect(kernel.handle("/search")).rejects.toMatchObject({
      code: "MISSING_REQUIRED_FLAGS",
    });
    expect(kernel.transcript.some((event) => event.kind === "error")).toBe(true);
  });

  it("answers /plan and /build with the deterministic 10B notice (no invention)", async () => {
    const kernel = new HarnessKernel();
    expect(await kernel.handle("/plan")).toBeUndefined();
    expect(await kernel.handle("/build")).toBeUndefined();
    const infos = kernel.transcript.filter((event) => event.kind === "info");
    expect(infos.every((event) => event.text.includes("Task 10B"))).toBe(true);
  });

  it("clears the transcript on /clear and /new", async () => {
    const kernel = new HarnessKernel();
    await kernel.handle("/help");
    await kernel.handle("/clear");
    expect(kernel.transcript.filter((event) => event.kind === "info").length).toBe(1);
    await kernel.handle("/new");
    expect(kernel.transcript[0]).toMatchObject({ kind: "info", text: "New session." });
  });

  it("prints the goodbye on /exit", async () => {
    const kernel = new HarnessKernel();
    expect(await kernel.handle("/exit")).toBe(EXIT_GOODBYE);
    expect(kernel.transcript.at(-1)).toMatchObject({ kind: "info", text: EXIT_GOODBYE });
  });

  it("rejects unknown commands with the help pointer", async () => {
    const kernel = new HarnessKernel();
    await expect(kernel.handle("/frobnicate")).rejects.toThrow(/Unknown command/);
  });
});
