import { describe, expect, it } from "vitest";
import type { AttributeUiTree } from "@orionstack/ai";
import { waitForHmrWave } from "../build-compiler";
import { emitAttributeUiTree, type EmitWaveStage } from "../ast/attribute-grammar-emitter";
import { emitPathBSlotSkeleton } from "../ast/path-b-slot-emitter";
import { createVfs } from "../vfs";

/**
 * Task 11J STEP 2 — the HMR-settle wave barrier: `waitForHmrWave` polls the
 * live dev server until the freshly flushed wave is ACTUALLY painting
 * (HTTP 200 + `data-orion-wave="<k>"` + NO `__next_error__`), the timeout
 * is a non-fatal diagnostic, and the final wave emits clean production TSX
 * (no marker — byte-identical to the atomic emission).
 */

const TREE: AttributeUiTree = {
  mode: "path_a",
  entityName: "todo",
  heading: "Tasks",
  inputPlaceholder: "Add a task",
  submitLabel: "Add",
  emptyStateText: "No tasks yet.",
  fields: [{ name: "title", label: "Title", kind: "text" }],
  filterLabels: [],
  shell: "centered_container",
  surface: "card",
  maxWidth: "lg",
  hasHeader: true,
  hasForm: true,
  hasFilterTabs: false,
  hasStats: false,
  collectionView: "row_list",
  selectedShadcnComponents: ["card", "input", "button"],
  requiredNpmDeps: [],
  darkMode: "dark",
  themeTokens: {},
  answers: {},
};

const PATH_B_TREE: AttributeUiTree = {
  ...TREE,
  mode: "path_b",
  pathBReason: "path coverage 0.30 < 0.7",
  collectionView: "none",
  hasForm: false,
  hasFilterTabs: false,
  selectedShadcnComponents: ["card", "button"],
};

function htmlResponse(status: number, body: string): Response {
  return new Response(body, { status });
}

describe("waitForHmrWave (Task 11J STEP 2)", () => {
  it("polls until data-orion-wave appears without error markers, then settles", async () => {
    const bodies = [
      htmlResponse(500, "booting"),
      htmlResponse(
        200,
        '<div data-orion-wave="2">...__next_error__ marker from the OLD overlay...',
      ),
      htmlResponse(200, `<div data-orion-wave="2">painted</div>`),
    ];
    const fetches: string[] = [];
    const sleeps: number[] = [];
    const timeouts: { wave: number }[] = [];
    const settled = await waitForHmrWave({
      url: "http://127.0.0.1:3000/",
      wave: 2,
      settleMs: 120,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: (async (url: string | URL) => {
        fetches.push(String(url));
        const body = bodies[Math.min(fetches.length - 1, bodies.length - 1)] as Response;
        return body;
      }) as typeof fetch,
      onTimeout: (wave) => timeouts.push({ wave }),
    });
    expect(settled).toBe(true);
    expect(fetches.length).toBe(3);
    // The settle pause runs AFTER the wave is observed.
    expect(sleeps).toContain(120);
    expect(timeouts).toEqual([]);
  });

  it("times out gracefully (non-fatal) when the wave never paints", async () => {
    const timeouts: { wave: number; url: string }[] = [];
    const settled = await waitForHmrWave({
      url: "http://127.0.0.1:3000/",
      wave: 3,
      timeoutMs: 250,
      settleMs: 0,
      sleep: async () => {},
      fetchImpl: (async () => htmlResponse(200, "<div>no marker here</div>")) as typeof fetch,
      onTimeout: (wave, url) => timeouts.push({ wave, url }),
    });
    expect(settled).toBe(false);
    expect(timeouts).toEqual([{ wave: 3, url: "http://127.0.0.1:3000/" }]);
  });

  it("a network failure keeps polling until the deadline (dev server restarts)", async () => {
    let calls = 0;
    const settled = await waitForHmrWave({
      url: "http://127.0.0.1:3000/",
      wave: 1,
      timeoutMs: 200,
      settleMs: 0,
      sleep: async () => {},
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(settled).toBe(false);
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

describe("HMR wave markers (Task 11J STEP 2)", () => {
  it("waves 1..3 stamp data-orion-wave; the final wave strips it (byte-identical)", () => {
    const stages: { stage: EmitWaveStage; wave: number | undefined }[] = [
      { stage: "shell", wave: 1 },
      { stage: "form", wave: 2 },
      { stage: "display", wave: 3 },
      { stage: "complete", wave: undefined },
    ];
    for (const { stage, wave } of stages) {
      const vfs = createVfs();
      emitAttributeUiTree(TREE, vfs, {
        projectRoot: "/tmp",
        waveStage: stage,
        ...(wave === undefined ? {} : { waveMarker: wave }),
      });
      const source = vfs.readFile("src/components/todo-workspace.tsx");
      if (stage === "complete") {
        expect(source).not.toContain("data-orion-wave");
      } else {
        expect(source).toContain(`data-orion-wave="${wave}"`);
      }
    }
    // Wave 4 (complete) is BYTE-IDENTICAL to the atomic emission.
    const atomicVfs = createVfs();
    emitAttributeUiTree(TREE, atomicVfs, { projectRoot: "/tmp" });
    const completeVfs = createVfs();
    emitAttributeUiTree(TREE, completeVfs, { projectRoot: "/tmp", waveStage: "complete" });
    expect(completeVfs.readFile("src/components/todo-workspace.tsx")).toBe(
      atomicVfs.readFile("src/components/todo-workspace.tsx"),
    );
  });

  it("the Path B live canvas stamps the marker and the final wave strips it", () => {
    const waveVfs = createVfs();
    emitPathBSlotSkeleton(PATH_B_TREE, waveVfs, "/tmp", 1);
    expect(waveVfs.readFile("src/components/todo-workspace.tsx")).toContain('data-orion-wave="1"');
    const finalVfs = createVfs();
    emitPathBSlotSkeleton(PATH_B_TREE, finalVfs, "/tmp");
    expect(finalVfs.readFile("src/components/todo-workspace.tsx")).not.toContain("data-orion-wave");
    // The styled shell is present either way (Theme + Card/Header + slot).
    expect(finalVfs.readFile("src/components/todo-workspace.tsx")).toContain("data-orion-slot");
  });
});
