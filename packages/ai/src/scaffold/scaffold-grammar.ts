import { validateGoogleQuestion, type AiSdkQuestion } from "@orionstack/adapters";

/**
 * Scaffold decision grammar (Task 10D STEP 1 — official `create-next-app`).
 *
 * `orion init` no longer ships a vendored template: it drives the OFFICIAL
 * `create-next-app@<pinned>` CLI, and THIS grammar lets the decision model
 * (`gemini-decision-2`) fill in the create-next-app flags that are genuinely
 * decidable. Flags the pipeline structurally requires (`--ts --tailwind
 * --app --src-dir --import-alias "@/*" --skip-install`) are documented
 * constants — the decision model never gets to break the compiler contract.
 *
 * When no provider key is configured, callers fall back to
 * {@link DEFAULT_SCAFFOLD_DECISIONS} and MUST surface
 * `source: "defaults"` in their output (visible provenance, never a silent
 * fake "decision").
 */

/** Package managers `create-next-app` can bootstrap with (`--use-*` flags). */
export const SCAFFOLD_PACKAGE_MANAGERS = ["pnpm", "npm", "bun", "yarn"] as const;

export type ScaffoldPackageManager = (typeof SCAFFOLD_PACKAGE_MANAGERS)[number];

/** The decided create-next-app flag inputs. */
export interface ScaffoldDecisions {
  /** `--use-pnpm` | `--use-npm` | `--use-bun` | `--use-yarn` + install PM. */
  readonly packageManager: ScaffoldPackageManager;
  /** `--react-compiler` (React Compiler enabled). */
  readonly reactCompiler: boolean;
  /** `git init` + initial commit in the scaffolded project after flush. */
  readonly git: boolean;
  /** Provenance: real decision call vs. documented defaults (unkeyed). */
  readonly source: "decision-model" | "defaults";
}

/** Documented defaults used ONLY when no decision-provider key is set. */
export const DEFAULT_SCAFFOLD_DECISIONS: ScaffoldDecisions = {
  packageManager: "pnpm",
  reactCompiler: false,
  git: true,
  source: "defaults",
};

/** One scaffold question (same shape as the build grammar's questions). */
export interface ScaffoldQuestion {
  readonly key: string;
  readonly type: "boolean" | "choice";
  readonly instructions: string;
  readonly criteria?: Record<string, string>;
}

/** The three decidable create-next-app flags (validated against Google). */
export function buildScaffoldQuestions(): readonly ScaffoldQuestion[] {
  return [
    {
      key: "scaffold__package_manager",
      type: "choice",
      instructions:
        "Which package manager should the scaffolded project use for installs and scripts?",
      criteria: {
        pnpm: "pnpm — fast, strict node_modules (Orion's own default).",
        npm: "npm — the Node.js default client.",
        bun: "bun — very fast installs and script runner.",
        yarn: "yarn classic — plug'n'play-free classic layout.",
      },
    },
    {
      key: "scaffold__react_compiler",
      type: "boolean",
      instructions: "Enable React Compiler (--react-compiler) for automatic memoization?",
      criteria: {
        true: "Enable React Compiler — Next.js memoizes components automatically.",
        false: "Keep the scaffold lean without React Compiler.",
      },
    },
    {
      key: "scaffold__git",
      type: "boolean",
      instructions: "Initialize a git repository with an initial commit in the new project?",
      criteria: {
        true: "Run git init + an initial commit after scaffolding.",
        false: "Leave version control to the user.",
      },
    },
  ];
}

/** Validates one scaffold question against the Google contract. */
function assertValid(question: ScaffoldQuestion, defaultValue: unknown): ScaffoldQuestion {
  validateGoogleQuestion({
    key: question.key,
    library: "grammar",
    libraryVersion: "grammar",
    category: "page_structure",
    kind: question.type,
    instructions: question.instructions,
    ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
    defaultValue,
    compilerSupported: true,
  } as Parameters<typeof validateGoogleQuestion>[0]);
  return question;
}

/** The scaffold questions in the AI SDK `experimental_decide` shape. */
export function buildScaffoldQuestionMap(): Record<string, AiSdkQuestion> {
  return Object.fromEntries(
    assertValidQuestions().map((question) => [
      question.key,
      {
        key: question.key,
        type: question.type,
        instructions: question.instructions,
        ...(question.criteria === undefined ? {} : { criteria: question.criteria }),
      } satisfies AiSdkQuestion,
    ]),
  );
}

function assertValidQuestions(): readonly ScaffoldQuestion[] {
  return buildScaffoldQuestions().map((question) =>
    assertValid(question, question.key === "scaffold__package_manager" ? "pnpm" : true),
  );
}

/** Reads a choice answer (`{ choice }`) with a hard default. */
function readChoice(answers: Readonly<Record<string, unknown>>, key: string, fallback: string) {
  const answer = answers[key] as { readonly choice?: unknown } | undefined;
  const choice = answer?.choice;
  return typeof choice === "string" && choice !== "" ? choice : fallback;
}

/** Reads a boolean answer (`{ probability }`), ≥0.5 means true. */
function readBool(answers: Readonly<Record<string, unknown>>, key: string, fallback: boolean) {
  const answer = answers[key] as { readonly probability?: unknown } | undefined;
  const probability = answer?.probability;
  return typeof probability === "number" ? probability >= 0.5 : fallback;
}

/**
 * Maps raw `experimental_decide` answers to the typed scaffold decisions.
 * Unknown values clamp to the documented defaults — the flag set fed to the
 * official CLI is always a closed, validated enum.
 */
export function scaffoldDecisionsFromAnswers(
  answers: Readonly<Record<string, unknown>>,
): ScaffoldDecisions {
  const rawManager = readChoice(answers, "scaffold__package_manager", "pnpm");
  const packageManager = (SCAFFOLD_PACKAGE_MANAGERS as readonly string[]).includes(rawManager)
    ? (rawManager as ScaffoldPackageManager)
    : "pnpm";
  return {
    packageManager,
    reactCompiler: readBool(answers, "scaffold__react_compiler", false),
    git: readBool(answers, "scaffold__git", true),
    source: "decision-model",
  };
}
