import { experimental_decide } from "ai";
import {
  assertAdapterQuestionSupported,
  EXIT_CODES,
  OrionError,
  type DecisionModelTier,
  type DecisionQuestion,
} from "@orionstack/core";
import type { DecisionModelResolution } from "./resolve-model";
import { assertResolvedTierSupports } from "./resolve-model";

/**
 * Init question pruner: turns a natural-language prompt into deterministic
 * init prefill (db, deploy, suggestedName, needsAuth).
 *
 * - Decision-model present → typed `experimental_decide` questions.
 * - Offline → keyword heuristics. Orion NEVER breaks without API keys.
 */

export type PrunerMode = "decision-model" | "offline-heuristic";

export interface PrunedInitOptions {
  readonly db?: "libsql" | "postgres";
  readonly deploy?: "vercel" | "docker";
  readonly needsAuth?: boolean;
  readonly mode: PrunerMode;
  readonly suggestedName?: string;
}

export interface PruneInitQuestionsOptions {
  readonly prompt: string;
  /** Resolved model (from resolveDecisionModel) — omit for pure offline. */
  readonly resolution?: DecisionModelResolution;
  /** Explicit CLI flags always win over anything the prompt says. */
  readonly flags?: {
    readonly db?: string;
    readonly deploy?: string;
    readonly name?: string;
  };
}

/** Offline keyword maps — deterministic and sorted for stability. */
const DB_KEYWORDS: readonly {
  readonly db: "libsql" | "postgres";
  readonly words: readonly string[];
}[] = [
  { db: "postgres", words: ["postgres", "postgresql", "pg", "neon", "supabase"] },
  { db: "libsql", words: ["libsql", "sqlite", "turso", "sqld"] },
];
const DEPLOY_KEYWORDS: readonly {
  readonly deploy: "docker" | "vercel";
  readonly words: readonly string[];
}[] = [
  { deploy: "docker", words: ["docker", "container", "self-host", "selfhost", "vps"] },
  { deploy: "vercel", words: ["vercel", "serverless", "edge"] },
];
const AUTH_KEYWORDS = ["auth", "login", "sign in", "sign-in", "session", "account", "user"];
const NAME_PATTERNS = [
  /(?:named|called|name it|project name)\s+["'`]?([a-z][a-z0-9-]{1,40})["'`]?/i,
  /\bcreate\b.*?\b(?:app|saas|project)\s+(?:named\s+)?["'`]?([a-z][a-z0-9-]{1,40})["'`]?/i,
];

/** Deterministic offline heuristic (always safe to run, no network). */
export function pruneInitQuestionsOffline(prompt: string): PrunedInitOptions {
  const lower = prompt.toLowerCase();
  let db: "libsql" | "postgres" | undefined;
  for (const entry of DB_KEYWORDS) {
    if (entry.words.some((word) => lower.includes(word))) {
      db = entry.db;
      break;
    }
  }
  let deploy: "vercel" | "docker" | undefined;
  for (const entry of DEPLOY_KEYWORDS) {
    if (entry.words.some((word) => lower.includes(word))) {
      deploy = entry.deploy;
      break;
    }
  }
  let suggestedName: string | undefined;
  for (const pattern of NAME_PATTERNS) {
    const match = pattern.exec(prompt);
    const candidate = match?.[1]?.trim();
    if (candidate !== undefined && candidate !== "") {
      suggestedName = candidate.toLowerCase();
      break;
    }
  }
  const needsAuth = AUTH_KEYWORDS.some((word) => lower.includes(word));
  return {
    ...(db === undefined ? {} : { db }),
    ...(deploy === undefined ? {} : { deploy }),
    ...(suggestedName === undefined ? {} : { suggestedName }),
    needsAuth,
    mode: "offline-heuristic",
  };
}

/** Builds the typed decision questions for the model tier. */
function buildDecisionQuestions(): DecisionQuestion[] {
  return [
    {
      default: "libsql",
      id: "db",
      options: ["libsql", "postgres"],
      prompt: "Which database engine fits the user's request best?",
      type: "choice",
    },
    {
      default: "vercel",
      id: "deploy",
      options: ["vercel", "docker"],
      prompt: "Which deploy target fits the user's request best?",
      type: "choice",
    },
    {
      default: true,
      id: "needsAuth",
      prompt: "Does the user's request imply authentication is wanted?",
      type: "boolean",
    },
  ];
}

/** Maps an SDK decision answer union onto the pruner result fields. */
function applyDecisionAnswers(
  answers: Readonly<Record<string, unknown>>,
  offline: PrunedInitOptions,
): PrunedInitOptions {
  const db = answers["db"];
  const deploy = answers["deploy"];
  const needsAuth = answers["needsAuth"];
  const dbChoice =
    typeof db === "object" && db !== null && "choice" in db
      ? (db as { choice: string }).choice
      : undefined;
  const deployChoice =
    typeof deploy === "object" && deploy !== null && "choice" in deploy
      ? (deploy as { choice: string }).choice
      : undefined;
  const authProbability =
    typeof needsAuth === "object" &&
    needsAuth !== null &&
    "probability" in needsAuth &&
    typeof (needsAuth as { probability?: unknown }).probability === "number"
      ? (needsAuth as { probability: number }).probability
      : undefined;
  return {
    db: dbChoice === "postgres" || dbChoice === "libsql" ? dbChoice : offline.db,
    deploy: deployChoice === "vercel" || deployChoice === "docker" ? deployChoice : offline.deploy,
    needsAuth: authProbability === undefined ? offline.needsAuth : authProbability >= 0.5,
    mode: "decision-model",
    suggestedName: offline.suggestedName,
  };
}

/**
 * Prunes the init questions from the prompt. Name extraction always runs
 * offline (regex is the authority); db/deploy/needsAuth go through the
 * decision model when one is configured.
 */
export async function pruneInitQuestions(
  options: PruneInitQuestionsOptions,
): Promise<PrunedInitOptions> {
  const offline = pruneInitQuestionsOffline(options.prompt);
  const resolution = options.resolution;
  const result: PrunedInitOptions = {
    ...offline,
    suggestedName: options.flags?.name ?? offline.suggestedName,
    ...(options.flags?.db === undefined ? {} : { db: options.flags.db as "libsql" | "postgres" }),
    ...(options.flags?.deploy === undefined
      ? {}
      : { deploy: options.flags.deploy as "vercel" | "docker" }),
  };

  if (resolution?.model === undefined) {
    return result;
  }

  const tier: DecisionModelTier =
    resolution.tier === "offline" ? "mock-or-heuristic" : resolution.tier;
  const questions = buildDecisionQuestions();
  // Contract: the no-box gate runs BEFORE every experimental_decide call.
  assertAdapterQuestionSupported(tier, questions);
  assertResolvedTierSupports(resolution, questions);

  let answers: Readonly<Record<string, unknown>>;
  try {
    const decision = await experimental_decide({
      model: resolution.model,
      questions: {
        db: {
          criteria: {
            libsql: "Turso/libSQL embedded edge database",
            postgres: "PostgreSQL (Neon, self-hosted)",
          },
          instructions: questions[0]?.prompt ?? null,
          type: "choice",
        },
        deploy: {
          criteria: { docker: "Dfile container deploy", vercel: "Serverless edge deploy" },
          instructions: questions[1]?.prompt ?? null,
          type: "choice",
        },
        needsAuth: {
          criteria: { false: "no user accounts implied", true: "users/sessions implied" },
          instructions: questions[2]?.prompt ?? null,
          type: "boolean",
        },
      },
      state: [
        {
          type: "json",
          value: { prompt: options.prompt, offlineHeuristic: offline },
        },
      ] as unknown as Parameters<typeof experimental_decide>["0"]["state"],
    });
    answers = decision.answers;
  } catch (cause) {
    throw new OrionError("init prompt pruning failed via the decision model.", {
      cause,
      code: "DECISION_MODEL_ERROR",
      details: { source: resolution.source, tier },
      exitCode: EXIT_CODES.RUNTIME_ERROR,
      fixCommand: "Retry without --prompt or unset the provider API key to use offline mode.",
    });
  }

  const decided = applyDecisionAnswers(answers, result);
  return {
    ...decided,
    ...(options.flags?.db === undefined ? {} : { db: options.flags.db as "libsql" | "postgres" }),
    ...(options.flags?.deploy === undefined
      ? {}
      : { deploy: options.flags.deploy as "vercel" | "docker" }),
    suggestedName: options.flags?.name ?? decided.suggestedName,
  };
}
