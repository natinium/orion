import { hasToolCall, ToolLoopAgent, tool, stepCountIs } from "ai";
import { EXIT_CODES, OrionBlueprintSchema, OrionError } from "@orionstack/core";
import type { OrionBlueprint } from "@orionstack/core";
import { z } from "zod";
import type { LanguageModel } from "ai";

/**
 * System 2 blueprint planner: a `ToolLoopAgent` that MUST emit its final
 * answer through the `submit_blueprint` tool, whose input schema is the
 * core `OrionBlueprintSchema` — strictly Zod-validated, no free-form JSON
 * can escape into the compiler.
 */

const submitBlueprintTool = tool({
  description:
    "Submit the final Orion blueprint (feature.crud | ui.table | ui.card). Call exactly once with the complete validated JSON.",
  inputSchema: OrionBlueprintSchema,
});

export interface BlueprintPlanResult {
  readonly blueprint: OrionBlueprint;
  readonly steps: number;
  readonly toolCalls: number;
}

export interface PlanBlueprintOptions {
  /** Any V4 language model (mock in tests, native/adapter in production). */
  readonly model: LanguageModel;
  readonly prompt: string;
  /** Max agent steps (default 4). */
  readonly maxSteps?: number;
}

/**
 * Plans an Orion blueprint from the prompt.
 */
export async function planBlueprint(options: PlanBlueprintOptions): Promise<BlueprintPlanResult> {
  const maxSteps = options.maxSteps ?? 4;
  const agent = new ToolLoopAgent({
    instructions: [
      "You are Orion's System 2 planner.",
      "Resolve the user's request into EXACTLY ONE Orion blueprint.",
      'Valid kinds: "feature.crud", "ui.table", "ui.card".',
      "Complete the JSON against the schema and submit it with the submit_blueprint tool.",
      "If fields are ambiguous, choose the smallest sensible default; never ask follow-ups.",
    ].join(" "),
    model: options.model,
    stopWhen: [hasToolCall("submit_blueprint"), stepCountIs(maxSteps)],
    tools: { submit_blueprint: submitBlueprintTool },
  });

  let toolCalls = 0;
  let submitted: unknown = undefined;
  const result = await agent.generate({ prompt: options.prompt });
  toolCalls = result.steps.reduce((count, step) => count + step.toolCalls.length, 0);
  for (const step of result.steps) {
    for (const call of step.toolCalls) {
      if (call.toolName === "submit_blueprint") {
        submitted = call.input;
      }
    }
  }

  if (submitted === undefined) {
    throw new OrionError("blueprint planner finished without calling submit_blueprint.", {
      code: "BLUEPRINT_NOT_SUBMITTED",
      details: { steps: result.steps.length, text: result.text.slice(0, 500) },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "Retry, or run the command with explicit flags instead of --prompt.",
    });
  }

  const parsed = OrionBlueprintSchema.safeParse(submitted);
  if (!parsed.success) {
    throw new OrionError(
      `blueprint failed validation: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
      {
        code: "BLUEPRINT_INVALID",
        details: { issues: parsed.error.issues.map((issue) => issue.path.join(".")) },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      },
    );
  }

  return {
    blueprint: parsed.data,
    steps: result.steps.length,
    toolCalls,
  };
}

/** Blueprint-kind zod guard reused by callers that accept partial plans. */
export const blueprintKindSchema = z.object({
  kind: z.enum(["feature.crud", "ui.table", "ui.card"]),
});
