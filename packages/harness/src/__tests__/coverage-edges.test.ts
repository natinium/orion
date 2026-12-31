import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { UnifiedOption } from "@orionstack/adapters";
import { HarnessKernel, type KernelEvent } from "../kernel";
import { runParallelVerification } from "../orchestrator/workers/core";
import { EXIT_GOODBYE } from "../kernel";

/**
 * Branch-completion edges for the harness: provider-readiness limbs and the
 * search fallback chain — deterministic, spawn-free, offline.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-harness-edges-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

describe("kernel router edges", () => {
  it("status reports every provider branch from env presence only", async () => {
    const kernel = new HarnessKernel(undefined, {
      env: {
        OPENAI_API_KEY: "sk",
        ANTHROPIC_API_KEY: "ant",
        OLLAMA_BASE_URL: "http://127.0.0.1:11434",
        GEMINI_API_KEY: "gem",
      },
    });
    const payload = (await kernel.handle("/status")) as {
      provider: { google: boolean; legacyNative: boolean; adapter: boolean };
    };
    expect(payload.provider).toEqual({ adapter: true, google: true, legacyNative: true });
  });

  it("empty env strings do not count as configured providers", async () => {
    const kernel = new HarnessKernel(undefined, {
      env: { OPENAI_API_KEY: "", GEMINI_API_KEY: "", OLLAMA_BASE_URL: "" },
    });
    const payload = (await kernel.handle("/status")) as {
      provider: { google: boolean; legacyNative: boolean; adapter: boolean };
    };
    expect(payload.provider).toEqual({ adapter: false, google: false, legacyNative: false });
  });

  it("aliases /quit to the goodbye and /? to help", async () => {
    const kernel = new HarnessKernel();
    expect(await kernel.handle("/quit")).toBe(EXIT_GOODBYE);
    const help = (await kernel.handle("/?")) as { command: string }[];
    expect(help.length).toBeGreaterThan(0);
  });

  it("raw commands (no slash) are rejected like unknown commands", async () => {
    const kernel = new HarnessKernel();
    await expect(kernel.handle("build me a card")).rejects.toThrow(/Unknown command/);
  });

  it("events flow to the emitter and the transcript simultaneously", async () => {
    const emitted: KernelEvent[] = [];
    const kernel = new HarnessKernel((event) => emitted.push(event));
    await kernel.handle("/status");
    expect(emitted.length).toBeGreaterThan(0);
    expect(kernel.transcript).toEqual(emitted);
  });

  it("searchOptions uses the real registry when nothing is injected", async () => {
    const kernel = new HarnessKernel(undefined, { cwd: tempRoot });
    const result = await kernel.searchOptions("button variant", 3);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.length).toBeLessThanOrEqual(3);
    expect(result.narrowed.options.length).toBeGreaterThan(0);
  });
});

describe("injected option edge", () => {
  it("narrowing caps injected options at the configured budget", async () => {
    const many: UnifiedOption[] = Array.from({ length: 40 }, (_, index) => ({
      key: `grammar__opt_${index}`,
      library: "grammar" as const,
      libraryVersion: "grammar",
      category: "page_structure" as const,
      kind: "choice" as const,
      instructions: `Decide grammar option ${index} for the composed UI.`,
      criteria: { a: "a value", b: "b value" },
      defaultValue: "a",
      compilerSupported: true,
    }));
    const kernel = new HarnessKernel(undefined, { options: many });
    const payload = (await kernel.handle("/search opt")) as {
      narrowed: { options: { key: string }[] };
    };
    expect(payload.narrowed.options.length).toBe(35);
  });
});

describe("brownfield linter respect (Task 12A STEP 2)", () => {
  it("runs the repo's own scripts.lint through the detected PM when oxlint is absent", async () => {
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = join(tmpdir(), `orion-lint-respect-${process.pid}`);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "brownfield",
        scripts: { lint: 'node -e "process.exit(0)"' },
      }),
    );
    writeFileSync(join(root, "src", "app.ts"), "export const x = 1;\n");
    try {
      const result = await runParallelVerification({
        projectRoot: root,
        typecheck: false,
        formatCheck: false,
      });
      const lint = result.checks.find((check) => check.id === "lint");
      expect(lint?.ok).toBe(true);
      expect(lint?.outputTail).not.toContain("skipped");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }, 60_000);

  it("passes cleanly when NO linter exists at all (never a false failure)", async () => {
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = join(tmpdir(), `orion-no-linter-${process.pid}`);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "bare" }));
    try {
      const result = await runParallelVerification({
        projectRoot: root,
        typecheck: false,
        formatCheck: false,
      });
      const lint = result.checks.find((check) => check.id === "lint");
      expect(lint?.ok).toBe(true);
      expect(lint?.outputTail).toContain("skipped");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }, 60_000);
});
