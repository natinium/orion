import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OVERLAY_FILES } from "../templates-loader";
import { GENERATED_CANVAS_TEST_MARKER } from "../guardrails/flush";
import { generateCanvasSmokeTest } from "../jsx-emitter";

/**
 * Task 10E STEP 3 + STEP 6 — overlay contract: the jsdom polyfill setup is
 * wired into the scaffold vitest config, the agent SKILL.md ships in BOTH
 * agent skill dirs (and matches the CLI-bundled copy byte-for-byte), and
 * every declared overlay file actually exists on disk.
 */

const compilerRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const overlayRoot = join(compilerRoot, "overlays");
const workspaceRoot = resolve(compilerRoot, "..", "..");

describe("overlay contract (Task 10E)", () => {
  it("every declared overlay file exists on disk", () => {
    for (const relPath of OVERLAY_FILES) {
      expect(existsSync(join(overlayRoot, relPath)), relPath).toBe(true);
    }
  });

  it("vitest.setup.ts polyfills ResizeObserver + matchMedia and wires jest-dom", () => {
    const setup = readFileSync(join(overlayRoot, "vitest.setup.ts"), "utf8");
    expect(setup).toContain("@testing-library/jest-dom/vitest");
    expect(setup).toContain('defineProperty(globalThis, "ResizeObserver"');
    expect(setup).toContain("window.matchMedia");
    expect(setup).toContain("observe");
    expect(setup).toContain("disconnect");
    const config = readFileSync(join(overlayRoot, "vitest.config.ts"), "utf8");
    expect(config).toContain('setupFiles: ["./vitest.setup.ts"]');
  });

  it("the machine-managed smoke test carries the regeneration marker", () => {
    const smoke = readFileSync(join(overlayRoot, "src/__tests__/base-smoke.test.tsx"), "utf8");
    expect(smoke).toContain(GENERATED_CANVAS_TEST_MARKER);
  });

  it("SKILL.md is identical across .agents/.claude overlays and the CLI bundle", () => {
    const agents = readFileSync(join(overlayRoot, ".agents/skills/orion/SKILL.md"), "utf8");
    const claude = readFileSync(join(overlayRoot, ".claude/skills/orion/SKILL.md"), "utf8");
    const bundled = readFileSync(join(workspaceRoot, "packages/cli/skills/orion/SKILL.md"), "utf8");
    expect(agents).toBe(claude);
    expect(agents).toBe(bundled);
    // The 4-step fast path + spec guidance are actually in the guide.
    expect(bundled).toContain("orion dev start --open --json");
    expect(bundled).toContain("orion init . --yes --json");
    expect(bundled).toContain("orion build");
    expect(bundled).toContain("orion check --json");
    expect(bundled).toContain("--spec");
    expect(bundled).toContain("Do NOT manually edit generated UI files");
  });

  it("generateCanvasSmokeTest carries the marker + workspace import", () => {
    const generated = generateCanvasSmokeTest({
      appTitle: "App",
      entityName: "task",
      heading: "Tasks",
      inputPlaceholder: "p",
      submitLabel: "s",
      emptyStateText: "e",
      fields: [],
      layout: {
        rootShell: "centered_card",
        outerSurface: "card",
        maxWidth: "lg",
        hasHeader: true,
      },
      regions: [{ index: 0, type: "list" }],
      themeTokens: {},
      componentOptions: {},
      requiredShadcnComponents: [],
      requiredNpmDeps: ["zod"],
    });
    expect(generated).toContain(GENERATED_CANVAS_TEST_MARKER);
    expect(generated).toContain("TaskWorkspace");
    expect(generated).toContain('name: "Tasks"');
  });
});
