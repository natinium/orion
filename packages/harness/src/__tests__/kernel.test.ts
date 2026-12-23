import { HarnessKernel } from "../kernel";
import type { KernelEvent } from "../kernel";
import { createMockDecisionModel, createMockPlannerModel } from "@orionstack/testing";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Headless kernel tests — every flow runs for real against temp dirs with
 * deterministic offline models (mock decision model + mock planner). No
 * TTY, no API keys, no network.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-kernel-"));

/** Collects events into a plain array for assertions. */
function collect(): { events: KernelEvent[] } {
  const events: KernelEvent[] = [];
  return { events };
}

/** Event-type accessor helper with proper union narrowing. */
function ofKind<T extends KernelEvent["type"]>(
  events: readonly KernelEvent[],
  kind: T,
): Extract<KernelEvent, { type: T }>[] {
  return events.filter((event): event is Extract<KernelEvent, { type: T }> => event.type === kind);
}

/** The scaffolded sample project (inited once per file). */
const projectRoot = join(tempRoot, "sample-app");

beforeAll(async () => {
  const kernel = new HarnessKernel({ cwd: tempRoot });
  await kernel.submit("create a libsql vercel app named sample-app");
  expect(existsSync(projectRoot)).toBe(true);
}, 120_000);

afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

describe("slash commands", () => {
  it("lists every command on /help", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("/help");
    const help = ofKind(sink.events, "assistant_message").at(-1);
    expect(help?.text).toContain("/init");
    expect(help?.text).toContain("/check");
    expect(help?.text).toContain("/exit");
  });

  it("switches PLAN → BUILD and emits mode_changed + assistant notes", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("/plan");
    expect(kernel.getMode()).toBe("PLAN");
    await kernel.submit("/build");
    expect(kernel.getMode()).toBe("BUILD");
    expect(ofKind(sink.events, "mode_changed").map((event) => event.mode)).toEqual([
      "PLAN",
      "BUILD",
    ]);
  });

  it("reports project status on /status", async () => {
    const kernel = new HarnessKernel({ cwd: projectRoot });
    await kernel.submit("/status");
    const status = ofKind(kernel.events, "assistant_message").at(-1);
    expect(status?.text).toContain("orion.json present");
    expect(status?.text).toContain("mode: BUILD");
  });

  it("reports the injected mock decision model on /model", async () => {
    const model = createMockDecisionModel([{ probe: { choice: "libsql", type: "choice" } }]);
    const kernel = new HarnessKernel({ cwd: tempRoot, decisionModel: model });
    await kernel.submit("/model");
    const decision = ofKind(kernel.events, "decision_made").at(-1);
    expect(decision?.tier).toBe("mock-or-heuristic");
    expect(decision?.source).toContain("orion.testing");
  });

  it("ends the session on /exit and resets on /new", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    await kernel.submit("/exit");
    expect(kernel.isDone()).toBe(true);
    // The goodbye moved to the launchers (EXIT_GOODBYE, printed after
    // unmount) — the kernel transcript stays free of it.
    expect(ofKind(kernel.events, "assistant_message")).toHaveLength(0);

    const fresh = new HarnessKernel({ cwd: tempRoot });
    await fresh.submit("/new");
    expect(fresh.getMode()).toBe("BUILD");
    expect(fresh.events).toHaveLength(2); // user_message + assistant_message
  });

  it("clears the transcript on /clear but keeps the kernel alive", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    await kernel.submit("/plan");
    kernel.clearTranscript();
    expect(kernel.events).toHaveLength(0);
    expect(kernel.isDone()).toBe(false);
  });
});

describe("init flow", () => {
  it("blocks writes in PLAN mode and prints the proposed command", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    await kernel.submit("/plan");
    await kernel.submit("create a postgres docker app named plan-only-app");
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.tool).toBe("compileInit");
    expect(finished?.summary).toBe("planned (PLAN mode)");
    expect(existsSync(join(tempRoot, "plan-only-app"))).toBe(false);
  });

  it("scaffolds a real app in BUILD mode with pruned db/deploy + asked name", async () => {
    const kernel = new HarnessKernel({
      cwd: tempRoot,
      askQuestion: async (question) => question.defaultValue ?? question.choices?.[0] ?? "",
    });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("create a postgres docker app named askless-app");
    expect(existsSync(join(tempRoot, "askless-app", "orion.json"))).toBe(true);
    const started = ofKind(sink.events, "tool_started").at(-1);
    expect(started?.tool).toBe("compileInit");
    expect(started?.detail).toContain("--db postgres");
    expect(started?.detail).toContain("--deploy docker");
    const finished = ofKind(sink.events, "tool_finished").at(-1);
    expect(finished?.ok).toBe(true);
    expect(finished?.summary).toContain("file(s)");
  });

  it("asks interactive questions when the prompt omits db/deploy", async () => {
    const answers: string[] = [];
    const kernel = new HarnessKernel({
      cwd: tempRoot,
      askQuestion: async (question) => {
        answers.push(question.id);
        return question.defaultValue ?? question.choices?.[0] ?? "";
      },
    });
    await kernel.submit("create an app named questioned-app");
    expect(answers).toContain("init.name");
    expect(answers).toContain("init.db");
    expect(answers).toContain("init.deploy");
    expect(existsSync(join(tempRoot, "questioned-app"))).toBe(true);
  });

  it("gates init behind approval in BUILD mode (Task 08 D2.2) and writes nothing on decline", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot, askApproval: async () => false });
    await kernel.submit("create a postgres docker app named declined-init");
    const approval = ofKind(kernel.events, "approval_requested").at(-1);
    expect(approval?.action).toBe("compileInit");
    // The approval reason shows the exact target path and command.
    expect(approval?.reason).toContain("declined-init");
    expect(approval?.reason).toContain("--db postgres");
    expect(approval?.reason).toContain("--deploy docker");
    expect(existsSync(join(tempRoot, "declined-init"))).toBe(false);
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.summary).toBe("declined by operator");
  });

  it("scaffolds after an explicit init approval", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot, askApproval: async () => true });
    await kernel.submit("create a libsql vercel app named approved-init");
    expect(existsSync(join(tempRoot, "approved-init", "orion.json"))).toBe(true);
  });
});

describe("feature flow", () => {
  it("requires approval in BUILD mode and writes on approval", async () => {
    const kernel = new HarnessKernel({ cwd: projectRoot, askApproval: async () => true });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("add feature invoices fields total:integer,status:enum(open|paid)");
    const blueprint = ofKind(sink.events, "blueprint_ready").at(-1);
    expect(blueprint?.blueprint.kind).toBe("feature.crud");
    expect(blueprint?.blueprint.name).toBe("invoices");
    if (blueprint?.blueprint.kind !== "feature.crud") {
      throw new Error("unreachable");
    }
    expect(blueprint.blueprint.fields).toHaveLength(2);
    expect(existsSync(join(projectRoot, "src", "features", "invoices"))).toBe(true);
  });

  it("writes nothing when the operator declines", async () => {
    const kernel = new HarnessKernel({ cwd: projectRoot, askApproval: async () => false });
    await kernel.submit("add feature declined-feature");
    expect(existsSync(join(projectRoot, "src", "features", "declined-feature"))).toBe(false);
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.summary).toBe("declined by operator");
  });
});

describe("ui flow", () => {
  it("configures and compiles a card offline (heuristic archetype)", async () => {
    const kernel = new HarnessKernel({ cwd: projectRoot, askApproval: async () => true });
    const sink = collect();
    kernel.subscribe((event) => sink.events.push(event));
    await kernel.submit("add card spotlight");
    const decision = ofKind(sink.events, "decision_made").at(-1);
    expect(decision?.detail).toContain("card spotlight");
    const blueprint = ofKind(sink.events, "blueprint_ready").at(-1);
    expect(blueprint?.blueprint.kind).toBe("ui.card");
    expect(blueprint?.blueprint.name).toBe("spotlight");
    expect(existsSync(join(projectRoot, "src", "components", "spotlight", "card.tsx"))).toBe(true);
  });
});

describe("check / sync / eject flows", () => {
  it("runs the check gate and reports stages", async () => {
    // Spawn-free exec stub: lint/format/typecheck stages pass deterministically
    // regardless of machine load (the real spawn path is covered by the
    // security package + the CLI scaffold E2E job).
    const kernel = new HarnessKernel({
      checkExec: () => ({ status: 0, stderr: "", stdout: "" }),
      cwd: projectRoot,
    });
    await kernel.submit("/check");
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.tool).toBe("runOrionCheck");
    expect(finished?.summary).toMatch(/stage/);
  });

  it("syncs registries + lockfile on a plain sync request", async () => {
    const kernel = new HarnessKernel({ cwd: projectRoot });
    await kernel.submit("sync please");
    const finished = ofKind(kernel.events, "tool_finished").at(-1);
    expect(finished?.tool).toBe("runSync");
    expect(finished?.ok).toBe(true);
  });

  it("ejects only after explicit approval", async () => {
    const declining = new HarnessKernel({ cwd: projectRoot, askApproval: async () => false });
    await declining.submit("eject the runtime");
    expect(ofKind(declining.events, "assistant_message").at(-1)?.text).toContain("cancelled");

    const approving = new HarnessKernel({ cwd: projectRoot, askApproval: async () => true });
    await approving.submit("eject");
    expect(existsSync(join(projectRoot, "src", "lib", "orion", "core.ts"))).toBe(true);
  });
});

describe("System 2 planning (role-adaptive)", () => {
  it("refuses deep planning for external agent sessions", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot, isExternalAgent: true });
    await kernel.submit("plan a blueprint for a big invoices feature");
    expect(ofKind(kernel.events, "blueprint_ready")).toHaveLength(0);
    expect(ofKind(kernel.events, "assistant_message").at(-1)?.text).toContain(
      "disabled for external agent",
    );
  });

  it("explains offline limits without a planner model", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    await kernel.submit("plan a blueprint");
    expect(ofKind(kernel.events, "blueprint_ready")).toHaveLength(0);
    expect(ofKind(kernel.events, "assistant_message").at(-1)?.text).toContain("No planner model");
  });

  it("produces a validated blueprint with an explicit planner model", async () => {
    const planner = createMockPlannerModel([
      {
        toolCall: {
          input: {
            actions: ["bookmark"],
            font: "geist",
            gradient: "cool-glass",
            kind: "ui.card",
            mediaAspect: "1:1",
            name: "planned-card",
            preset: "vercel-mono",
            radius: "lg",
          },
          toolName: "submit_blueprint",
        },
      },
    ]);
    const kernel = new HarnessKernel({ cwd: tempRoot, plannerModel: planner });
    await kernel.submit("plan a vercel-mono metric card");
    const ready = ofKind(kernel.events, "blueprint_ready").at(-1);
    expect(ready?.origin).toBe("planner");
    expect(ready?.blueprint.kind).toBe("ui.card");
    expect(ready?.blueprint.name).toBe("planned-card");
  });
});

describe("fallbacks", () => {
  it("suggests the closest capabilities for unmapped prompts", async () => {
    const kernel = new HarnessKernel({ cwd: tempRoot });
    await kernel.submit("give me a paginated data table");
    const message = ofKind(kernel.events, "assistant_message").at(-1)?.text ?? "";
    expect(message).toContain("ui table");
  });

  it("surfaces errors as events (no throws escape submit)", async () => {
    // Re-initializing over the populated sample app triggers non-TTY
    // guardrail conflicts — a deterministic compile failure.
    const kernel = new HarnessKernel({
      cwd: tempRoot,
      askQuestion: async (question) => question.defaultValue ?? question.choices?.[0] ?? "",
    });
    await kernel.submit("create an app named sample-app");
    const error = ofKind(kernel.events, "error").at(-1);
    expect(error).toBeDefined();
  });
});
