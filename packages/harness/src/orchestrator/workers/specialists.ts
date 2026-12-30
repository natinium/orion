import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  checkBlockedPackageName,
  type RichContextPacket,
  type WorkProposal,
  type WorkerDecisionAnswer,
  type WorkerDecisionBus,
  type WorkerSpec,
} from "@orionstack/core";
import { applyConfidenceDefault, unwrapDecisionValue } from "@orionstack/ai";
import type { OrionBlackboard } from "../blackboard";
import { readProjectManifestInfo } from "./core";

/**
 * The 9 DECISION-SELECTED specialist workers (Task 11B STEP 3). Each one's
 * `description` is the Wave 0 `noul` criterion — write every description as
 * a positive-phrasing question so the selection call stays calibrated.
 */

/** Canvas-state facts helper (mirrors env-preflight's probes). */
function canvasFacts(projectRoot: string): { hasCanvas: boolean; hasUtils: boolean } {
  return {
    hasCanvas: existsSync(join(projectRoot, "components.json")),
    hasUtils: existsSync(join(projectRoot, "src", "lib", "utils.ts")),
  };
}

/** Reads one chosen value through the confidence gate (subjective axes). */
function gatedChoice(
  answer: WorkerDecisionAnswer,
  fallback: string,
  valid: readonly string[],
): { value: string; defaulted: boolean } {
  const raw = unwrapDecisionValue<string>(answer.answer, fallback);
  const picked = valid.includes(raw) ? raw : fallback;
  const result = applyConfidenceDefault<string>({
    answer: picked,
    confidence: answer.confidence,
    fallbackValue: fallback,
  });
  return { value: result.value, defaulted: result.defaulted };
}

/** Subjective aesthetic axes: fallback defaults + the accepted value lists. */
const SHADCN_STYLES = ["nova", "vega", "maia", "lyra", "mira", "luma", "sera", "rhea"] as const;
const SHADCN_BASES = ["radix", "base", "aria", "ui-sdk"] as const;
const SHADCN_THEMES = [
  "neutral",
  "stone",
  "zinc",
  "gray",
  "amber",
  "blue",
  "cyan",
  "emerald",
  "fuchsia",
  "green",
  "indigo",
  "lime",
  "orange",
  "pink",
  "purple",
  "red",
  "rose",
  "sky",
  "teal",
  "violet",
  "yellow",
  "mauve",
  "olive",
  "mist",
  "taupe",
] as const;
const SHADCN_FONTS = ["geist", "inter", "manrope", "space-grotesk", "ibm-plex-sans"] as const;

/** The 9 specialist worker specs. */
export const SPECIALIST_WORKER_SPECS: readonly WorkerSpec[] = [
  {
    id: "project-scaffold",
    tier: "specialist",
    phase: "scaffold",
    description:
      "Should the project directory be scaffolded from scratch because it is not initialized yet?",
    provides: ["scaffolded"],
    run: async (ctx) => {
      // Task 11E BUG 1: check the FILESYSTEM directly — the blackboard
      // snapshot was taken BEFORE env-preflight ran, so the fact was always
      // undefined and project-scaffold re-ran nextjs-app on an
      // already-initialized project (the Antigravity CONFIG_INVALID bug).
      const hasPackageJson = existsSync(join(ctx.options["projectRoot"] as string, "package.json"));
      if (hasPackageJson) {
        const board = ctx.options["board"] as OrionBlackboard | undefined;
        board?.logLine("project-scaffold", "package.json exists on disk — skipping scaffold");
        return undefined;
      }
      return {
        workerId: "project-scaffold",
        recipeCalls: [{ recipeId: "nextjs-app" }],
        fileWrites: [],
        resourceLocks: ["package.json", "tsconfig.json"],
        notes: ["directory is uninitialized — proposing the official scaffold recipe"],
      } satisfies WorkProposal;
    },
  },
  {
    id: "style-theme",
    tier: "specialist",
    phase: "design",
    description:
      "Should the request involve visual styling, theming, colors, fonts, or a design mood?",
    requires: ["project-scaffold"],
    resourceLocks: ["src/app/globals.css", "src/app/layout.tsx"],
    provides: ["decidedStyleAxes"],
    run: async (ctx) => {
      const prompt = ctx.richContext.prompt + (ctx.richContext.visualDirection ?? "");
      const uiSignal =
        /style|theme|dark|light|color|font|design|ui|app|card|list|table|dashboard|tracker|todo|landing|checklist/i.test(
          prompt,
        );
      if (!uiSignal) {
        const board = ctx.options["board"] as OrionBlackboard | undefined;
        board?.logLine("style-theme", "no UI styling signal in the request — skipping");
        return undefined;
      }
      // The decided axes fire through the COALESCED bus (one batched call
      // with every other worker's questions) and subjective axes pass the
      // confidence gate (< 0.35 → curated defaults).
      const [style, base, theme, font, mode] = await Promise.all([
        ctx.decisionBus.ask({
          key: "shadcn__style",
          kind: "choice",
          instructions: "Which visual style best matches the request?",
          options: [...SHADCN_STYLES],
        }),
        ctx.decisionBus.ask({
          key: "shadcn__base",
          kind: "choice",
          instructions: "Which component base should the canvas use?",
          options: [...SHADCN_BASES],
        }),
        ctx.decisionBus.ask({
          key: "shadcn__theme",
          kind: "choice",
          instructions: "Which theme palette best matches the request's colors and mood?",
          options: [...SHADCN_THEMES],
        }),
        ctx.decisionBus.ask({
          key: "shadcn__font",
          kind: "choice",
          instructions: "Which font best matches the request's brand mood?",
          options: [...SHADCN_FONTS],
        }),
        ctx.decisionBus.ask({
          key: "tailwind__mode",
          kind: "choice",
          instructions: "Should the UI render in dark or light mode?",
          options: ["dark", "light"],
        }),
      ]);
      const SHADCN_MODES = ["dark", "light"] as const;
      const modeChoice = gatedChoice(mode, "dark", SHADCN_MODES);
      const styleAxes = {
        style: gatedChoice(style, "nova", SHADCN_STYLES),
        base: gatedChoice(base, "radix", SHADCN_BASES),
        theme: gatedChoice(theme, "neutral", SHADCN_THEMES),
        font: gatedChoice(font, "geist", SHADCN_FONTS),
        tailwindMode: modeChoice,
      };
      const board = ctx.options["board"] as OrionBlackboard | undefined;
      board?.recordFacts("style-theme", { decidedStyleAxes: styleAxes });
      board?.logLine(
        "style-theme",
        `style=${styleAxes.style.value}${styleAxes.style.defaulted ? " (defaulted)" : ""} ` +
          `base=${styleAxes.base.value} theme=${styleAxes.theme.value}${styleAxes.theme.defaulted ? " (defaulted)" : ""} ` +
          `font=${styleAxes.font.value}${styleAxes.font.defaulted ? " (defaulted)" : ""} ` +
          `mode=${styleAxes.tailwindMode.value}${styleAxes.tailwindMode.defaulted ? " (defaulted)" : ""}`,
      );
      const facts = canvasFacts(ctx.options["projectRoot"] as string);
      return {
        workerId: "style-theme",
        // The canvas init runs ONLY when the build-time recipe owns it
        // (components.json missing) — build commits this call through the
        // official shadcn recipe.
        recipeCalls: facts.hasCanvas ? [] : [{ recipeId: "shadcn", options: styleAxes }],
        fileWrites: [],
        resourceLocks: ["src/app/globals.css", "src/app/layout.tsx", "components.json"],
        notes: [`decided axes: style=${styleAxes.style.value} theme=${styleAxes.theme.value}`],
      } satisfies WorkProposal;
    },
  },
  {
    id: "ui-tree",
    tier: "specialist",
    phase: "build",
    description:
      "Should the request produce user-facing UI components, screens, or an app interface?",
    requires: ["style-theme"],
    resourceLocks: ["src/app/page.tsx", "src/app/layout.tsx", "src/app/globals.css"],
    provides: ["uiTree"],
    run: async (ctx) => {
      const buildUi = ctx.options["buildUi"] as
        | ((ctx: {
            readonly richContext: RichContextPacket;
            readonly decisionBus: WorkerDecisionBus;
            readonly options: Readonly<Record<string, unknown>>;
          }) => Promise<{
            readonly ok: boolean;
            readonly files: readonly string[];
            readonly done: boolean;
          }>)
        | undefined;
      if (buildUi === undefined) {
        return undefined;
      }
      const outcome = await buildUi({
        richContext: ctx.richContext,
        decisionBus: ctx.decisionBus,
        options: ctx.options,
      });
      const board = ctx.options["board"] as OrionBlackboard | undefined;
      board?.recordFacts("ui-tree", { uiBuild: outcome });
      board?.logLine(
        "ui-tree",
        `ui build ${outcome.ok ? "succeeded" : "failed"} — ${outcome.files.length} file(s), done=${outcome.done}`,
      );
      return {
        workerId: "ui-tree",
        recipeCalls: [],
        fileWrites: [],
        // The compile surface owns these shared files through its own
        // guardrails; the commit stage treats them as already-committed.
        resourceLocks: ["src/app/page.tsx", "src/app/layout.tsx", "src/app/globals.css"],
        notes: [`ui build files: ${outcome.files.join(", ")}`],
      } satisfies WorkProposal;
    },
  },
  {
    id: "config-tuning",
    tier: "specialist",
    phase: "build",
    description:
      "Should build or compiler configuration (tsconfig, bundler, dev-server settings) be tuned?",
    provides: ["configTuning"],
    run: async (ctx) => {
      const requested = /config|tsconfig|bundler|turbopack|compiler options|strict/i.test(
        ctx.richContext.prompt,
      );
      if (!requested) {
        return undefined;
      }
      const board = ctx.options["board"] as OrionBlackboard | undefined;
      board?.logLine("config-tuning", "config tuning requested — proposing tsconfig sanity patch");
      return {
        workerId: "config-tuning",
        recipeCalls: [],
        fileWrites: [],
        resourceLocks: ["tsconfig.json"],
        notes: ["config tuning flagged — the recipe chain owns the canonical tsconfig guarantees"],
      } satisfies WorkProposal;
    },
  },
  {
    id: "quality-tooling",
    tier: "specialist",
    phase: "tool_setup",
    description: "Should linting or formatting tooling be ensured for the project?",
    provides: ["qualityTooling"],
    run: async (ctx) => {
      const projectRoot = ctx.options["projectRoot"] as string;
      const hasTsConfig = existsSync(join(projectRoot, "tsconfig.json"));
      const hasOxlintConfig = existsSync(join(projectRoot, ".oxlintrc.json"));
      if (!hasTsConfig || hasOxlintConfig) {
        return undefined;
      }
      return {
        workerId: "quality-tooling",
        recipeCalls: [{ recipeId: "oxc-quality" }],
        fileWrites: [],
        resourceLocks: ["package.json", ".oxlintrc.json", ".oxfmtrc.json"],
        notes: ["tsconfig present without the Oxc config pair — proposing oxc-quality"],
      } satisfies WorkProposal;
    },
  },
  {
    id: "dependency-guard",
    tier: "specialist",
    phase: "tool_setup",
    description:
      "Should the project dependencies be audited for squat packages, duplicates, or unsafe pins?",
    provides: ["dependencyAudit"],
    run: async (ctx) => {
      const projectRoot = ctx.options["projectRoot"] as string;
      const manifest = readProjectManifestInfo(projectRoot);
      const names = [
        ...Object.keys(manifest.dependencies),
        ...Object.keys(manifest.devDependencies),
      ];
      const squats: string[] = [];
      for (const name of names) {
        const verdict = checkBlockedPackageName(name);
        if (!verdict.ok) {
          squats.push(name);
        }
      }
      const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
      const board = ctx.options["board"] as OrionBlackboard | undefined;
      board?.recordFacts("dependency-guard", { squats, duplicates, audited: names.length });
      board?.logLine(
        "dependency-guard",
        `audited ${names.length} deps — squats=${squats.length}, duplicates=${duplicates.length}`,
      );
      return {
        workerId: "dependency-guard",
        recipeCalls: [],
        fileWrites: [],
        resourceLocks: [],
        notes: squats.length > 0 ? [`SQUAT dependencies found: ${squats.join(", ")}`] : [],
      } satisfies WorkProposal;
    },
  },
  {
    id: "testing",
    tier: "specialist",
    phase: "tool_setup",
    description: "Should automated tests or a test runner be set up or updated?",
    provides: ["testingSetup"],
    run: async (ctx) => {
      const projectRoot = ctx.options["projectRoot"] as string;
      const manifest = readProjectManifestInfo(projectRoot);
      const hasReact = manifest.dependencies["react"] !== undefined;
      const hasVitestConfig = existsSync(join(projectRoot, "vitest.config.ts"));
      if (!hasReact || hasVitestConfig) {
        return undefined;
      }
      return {
        workerId: "testing",
        recipeCalls: [{ recipeId: "vitest" }],
        fileWrites: [],
        resourceLocks: ["package.json", "vitest.config.ts", "vitest.setup.ts"],
        notes: ["react present without a vitest runner — proposing the vitest recipe"],
      } satisfies WorkProposal;
    },
  },
  {
    id: "dev-server",
    tier: "specialist",
    phase: "ops",
    description: "Should a live development server be started or kept running for hot reload?",
    provides: ["devServer"],
    run: async (ctx) => {
      if (ctx.options["watch"] !== true && ctx.options["open"] !== true) {
        return undefined;
      }
      const startDetached = ctx.options["startDevServer"] as
        | ((options: { projectRoot: string; open: boolean }) => Promise<{
            url: string;
            pid?: number;
            logPath: string;
          }>)
        | undefined;
      if (startDetached === undefined) {
        return undefined;
      }
      const start = await startDetached({
        projectRoot: ctx.options["projectRoot"] as string,
        open: ctx.options["open"] === true,
      });
      const board = ctx.options["board"] as OrionBlackboard | undefined;
      board?.recordFacts("dev-server", { url: start.url, pid: start.pid ?? null });
      board?.logLine("dev-server", `live at ${start.url}`);
      return {
        workerId: "dev-server",
        recipeCalls: [],
        fileWrites: [],
        resourceLocks: [],
        notes: [`dev server live at ${start.url}`],
      } satisfies WorkProposal;
    },
  },
  {
    id: "docs",
    tier: "specialist",
    phase: "ops",
    description: "Should agent-facing documentation or README files be created or updated?",
    provides: ["docsSetup"],
    run: async (ctx) => {
      const projectRoot = ctx.options["projectRoot"] as string;
      const hasPackageJson = ctx.blackboard.facts["env-preflight"]?.["hasPackageJson"] === true;
      const hasClaudeMd = existsSync(join(projectRoot, "CLAUDE.md"));
      if (hasPackageJson && hasClaudeMd) {
        return undefined;
      }
      if (!hasPackageJson && !ctx.blackboard.facts["workflow-coordinator"]) {
        return undefined;
      }
      return {
        workerId: "docs",
        recipeCalls: [{ recipeId: "orion-agent-docs" }],
        fileWrites: [],
        resourceLocks: ["CLAUDE.md"],
        notes: ["agent docs missing — proposing the orion-agent-docs recipe"],
      } satisfies WorkProposal;
    },
  },
];
