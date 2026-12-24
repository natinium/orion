import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  buildUnifiedOptionRegistry,
  narrowOptionsForTask,
  serializeForAiSdkDecide,
} from "@orionstack/adapters";
import {
  createOrionGoogleRegistry,
  guardedDecide,
  missingApiKeyError,
  resolveGoogleApiKey,
} from "@orionstack/ai";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion decide "<prompt>"` — single-pass decision query over the narrowed
 * real option registry (Task 10B STEP 5). Agents call this to see exactly
 * what `gemini-decision-2` would choose for the reflected options without
 * compiling anything. Requires the BYOK key (exit 2 otherwise — never
 * guesses offline).
 */

/** All decision-relevant categories in one pass (default scope). */
const DEFAULT_CATEGORIES: readonly import("@orionstack/adapters").OptionCategory[] = [
  "theme_layout",
  "page_structure",
  "region_form",
  "region_list",
  "region_table",
];

export interface DecideCommandOptions {
  readonly categories?: string;
  readonly json?: boolean;
  readonly maxQuestions?: number;
}

export interface DecideCommandDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly credentialsPath?: string;
  readonly createRegistry?: typeof createOrionGoogleRegistry;
}

/** Parses `--categories a,b,c` against the known category set. */
function parseCategories(
  raw: string | undefined,
): readonly import("@orionstack/adapters").OptionCategory[] {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_CATEGORIES;
  }
  const requested = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  const unknown = requested.filter(
    (entry) => !(DEFAULT_CATEGORIES as readonly string[]).includes(entry),
  );
  if (unknown.length > 0) {
    throw new OrionError(`Unknown categories: ${unknown.join(", ")}.`, {
      code: "MISSING_REQUIRED_FLAGS",
      details: { available: DEFAULT_CATEGORIES },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand: 'orion decide --categories theme_layout,region_form "<prompt>"',
    });
  }
  return requested as readonly import("@orionstack/adapters").OptionCategory[];
}

/**
 * Runs one real `experimental_decide` pass. Exit codes: 0 answered ·
 * 2 validation/missing key.
 */
export async function runDecide(
  prompt: string | undefined,
  options: DecideCommandOptions,
  command: CommandContext,
  deps: DecideCommandDeps = {},
): Promise<number> {
  const { io } = command;
  const promptText = (prompt ?? "").trim();
  if (promptText === "") {
    throw new OrionError("No decide prompt provided.", {
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand: 'orion decide "a compact dark dashboard" --json',
    });
  }

  const keystoreOptions = {
    ...(deps.env === undefined ? {} : { env: deps.env }),
    ...(deps.credentialsPath === undefined ? {} : { credentialsPath: deps.credentialsPath }),
  };
  const resolution = await resolveGoogleApiKey(keystoreOptions);
  if (resolution === null) {
    throw missingApiKeyError();
  }
  const registryFactory = deps.createRegistry ?? createOrionGoogleRegistry;
  const registry = registryFactory({ apiKey: resolution.key });

  const registrySnapshot = await buildUnifiedOptionRegistry({ projectRoot: command.cwd });
  const maxQuestions = Math.min(Math.max(options.maxQuestions ?? 25, 1), 35);
  const narrowed = narrowOptionsForTask({
    options: registrySnapshot.options,
    categories: parseCategories(options.categories),
    prompt: promptText,
    maxQuestions,
  });
  if (narrowed.options.length === 0) {
    throw new OrionError("No compiler-supported options matched the requested categories.", {
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      details: { categories: parseCategories(options.categories) },
      fixCommand: 'orion cli search "<query>" --json',
    });
  }

  const questions = Object.fromEntries(
    narrowed.options.map((option) => [option.key, serializeForAiSdkDecide(option)]),
  );
  const { result, telemetry } = await guardedDecide({
    model: registry.decisionModel,
    modelId: registry.decisionModelId,
    state: promptText,
    questions,
  });

  const answers: Record<string, unknown> = {};
  for (const [key, answer] of Object.entries(result.answers)) {
    const typed = answer as { probability?: unknown; choice?: unknown; score?: unknown };
    if (typeof typed.probability === "number") {
      answers[key] = typed.probability;
    } else if (typeof typed.choice === "string") {
      answers[key] = typed.choice;
    } else if (typeof typed.score === "number") {
      answers[key] = typed.score;
    } else {
      answers[key] = "refusal";
    }
  }

  if (isJsonRequested(options)) {
    writeJsonData(io, "decide", {
      ok: true,
      prompt: promptText,
      answers,
      narrowedCount: narrowed.options.length,
      telemetry,
    });
  } else {
    io.stderr(
      `◆ ${narrowed.options.length} options decided in ${telemetry.latencyMs}ms ` +
        `(in=${telemetry.inputTokens ?? "?"} tok, out=${telemetry.outputTokens ?? "?"} tok, ` +
        `minConf=${telemetry.minConfidence ?? "n/a"})\n`,
    );
    for (const [key, value] of Object.entries(answers)) {
      io.stderr(`  ${key}: ${typeof value === "number" ? value.toFixed(3) : String(value)}\n`);
    }
    if (telemetry.lowConfidenceKeys.length > 0) {
      io.stderr(`▲ low confidence (<0.55): ${telemetry.lowConfidenceKeys.join(", ")}\n`);
    }
  }
  return EXIT_CODES.OK;
}
