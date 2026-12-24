import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { CheckExec } from "@orionstack/security";
import { runOrionCheck } from "@orionstack/security";
import {
  buildUnifiedOptionRegistry,
  createOptionSearch,
  narrowOptionsForTask,
  type NarrowedOptions,
} from "@orionstack/adapters";

/**
 * `@orionstack/harness` — headless kernel for external coding harnesses.
 *
 * The v3 kernel is a thin, event-sourced command shell: external harnesses
 * (Claude Code, Codex, OpenCode, …) drive Orion directly through `orion
 * --json` shell commands (CLI-first), so the kernel only routes discovery,
 * checking, and status commands. The bounded Decision Loop wires into
 * `/plan` and `/build` in Task 10B — until then they answer deterministically
 * without inventing output.
 */

/** Version of the harness package (mirrors the workspace release). */
export const ORION_VERSION = "0.1.0";

/** Final goodbye line, printed by any front-end AFTER it unwinds. */
export const EXIT_GOODBYE = "Orion session closed. Ship something great.";

/** npm package name of the harness. */
export const ORION_PACKAGE_NAME = "@orionstack/harness";

/** Kernel permission mode: PLAN read-only, BUILD writes files. */
export type KernelMode = "PLAN" | "BUILD";

/** Deterministic kernel events consumed by front-ends and tests. */
export type KernelEvent =
  | { readonly kind: "mode"; readonly mode: KernelMode }
  | { readonly kind: "info"; readonly text: string }
  | { readonly kind: "error"; readonly text: string; readonly code?: string }
  | { readonly kind: "result"; readonly command: string; readonly payload: unknown };

/** Slash commands the kernel routes (Task 10B extends with /plan /build). */
export const SLASH_COMMANDS: readonly {
  readonly command: string;
  readonly hint: string;
}[] = [
  { command: "/help", hint: "List available commands" },
  { command: "/status", hint: "Session status and provider readiness" },
  { command: "/search <query>", hint: "Search reflected library options" },
  { command: "/check", hint: "Run the Orion security + quality gate" },
  { command: "/plan", hint: "Decision Loop (lands in Task 10B)" },
  { command: "/build", hint: "Decision Loop + emit (lands in Task 10B)" },
  { command: "/clear", hint: "Clear the transcript" },
  { command: "/new", hint: "Start a new session" },
  { command: "/exit", hint: "Leave Orion" },
];

/** Injectable dependencies for deterministic tests. */
export interface KernelDeps {
  /** Working directory (defaults to process.cwd()). */
  readonly cwd?: string;
  /** Env map for provider-readiness probes (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Exec override for `orion check` (tests inject a fake runner). */
  readonly checkExec?: CheckExec;
  /** Option registry override (tests inject a tiny snapshot). */
  readonly options?: readonly import("@orionstack/adapters").UnifiedOption[];
}

/**
 * The headless kernel. Events are emitted through `emit` so any front-end
 * (embedded runner, future TUI, tests) consumes the same stream.
 */
export class HarnessKernel {
  private readonly cwd: string;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly checkExec: CheckExec | undefined;
  private readonly injectedOptions:
    | readonly import("@orionstack/adapters").UnifiedOption[]
    | undefined;
  private mode: KernelMode = "PLAN";
  private readonly events: KernelEvent[] = [];

  constructor(
    private readonly emit: (event: KernelEvent) => void = () => {},
    deps: KernelDeps = {},
  ) {
    this.cwd = deps.cwd ?? process.cwd();
    this.env = deps.env ?? process.env;
    this.checkExec = deps.checkExec;
    this.injectedOptions = deps.options;
  }

  /** Current permission mode. */
  get currentMode(): KernelMode {
    return this.mode;
  }

  /** Every event emitted so far (test convenience). */
  get transcript(): readonly KernelEvent[] {
    return this.events;
  }

  /** Switches PLAN/BUILD and emits the mode event. */
  setMode(mode: KernelMode): void {
    this.mode = mode;
    this.push({ kind: "mode", mode });
  }

  /**
   * Routes one slash command (with args) to its deterministic handler and
   * returns the trailing payload (or undefined for void commands).
   */
  async handle(input: string): Promise<unknown> {
    const trimmed = input.trim();
    const [rawCommand, ...rest] = trimmed.split(/\s+/);
    const command = (rawCommand ?? "").toLowerCase();
    const args = rest.join(" ").trim();

    switch (command) {
      case "/help":
      case "/?": {
        this.push({
          kind: "info",
          text: SLASH_COMMANDS.map((entry) => `${entry.command} — ${entry.hint}`).join("\n"),
        });
        return SLASH_COMMANDS;
      }
      case "/status": {
        const payload = {
          mode: this.mode,
          provider: providerReadiness(this.env),
          decisionLoop: "lands in Task 10B" as const,
        };
        this.push({ kind: "result", command: "/status", payload });
        return payload;
      }
      case "/search": {
        if (args === "") {
          const error = new OrionError("Usage: /search <query>", {
            code: "MISSING_REQUIRED_FLAGS",
            exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          });
          this.push({ kind: "error", text: error.message, code: error.code });
          throw error;
        }
        const payload = await this.searchOptions(args);
        this.push({ kind: "result", command: "/search", payload });
        return payload;
      }
      case "/check": {
        const report = await runOrionCheck({
          projectRoot: this.cwd,
          ...(this.checkExec === undefined ? {} : { exec: this.checkExec }),
        });
        this.push({ kind: "result", command: "/check", payload: report });
        return report;
      }
      case "/plan":
      case "/build": {
        this.push({
          kind: "info",
          text: "The bounded Decision Loop lands in Task 10B (gemini-decision-2 + JsxTreeEmitter). Use `/search` and `orion cli search` meanwhile.",
        });
        return undefined;
      }
      case "/clear":
      case "/new": {
        this.events.length = 0;
        this.push({
          kind: "info",
          text: command === "/new" ? "New session." : "Transcript cleared.",
        });
        return undefined;
      }
      case "/exit":
      case "/quit": {
        this.push({ kind: "info", text: EXIT_GOODBYE });
        return EXIT_GOODBYE;
      }
      default: {
        const error = new OrionError(
          `Unknown command "${rawCommand ?? ""}". Run /help for the command list.`,
          { code: "MISSING_REQUIRED_FLAGS", exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS },
        );
        this.push({ kind: "error", text: error.message, code: error.code });
        throw error;
      }
    }
  }

  /** Reflects + searches the unified option registry (offline-deterministic). */
  async searchOptions(
    query: string,
    limit = 5,
  ): Promise<{
    readonly hits: ReturnType<ReturnType<typeof createOptionSearch>["search"]>;
    readonly narrowed: NarrowedOptions;
  }> {
    const snapshotOptions =
      this.injectedOptions ?? (await buildUnifiedOptionRegistry({ projectRoot: this.cwd })).options;
    const { search } = createOptionSearch(snapshotOptions);
    const narrowed = narrowOptionsForTask({
      options: snapshotOptions,
      categories: ["theme_layout", "page_structure", "region_form", "region_list", "region_table"],
      prompt: query,
    });
    return { hits: search(query, limit), narrowed };
  }

  private push(event: KernelEvent): void {
    this.events.push(event);
    this.emit(event);
  }
}

/** Provider-readiness probe (never resolves models — env presence only). */
function providerReadiness(env: Readonly<Record<string, string | undefined>>): {
  readonly google: boolean;
  readonly legacyNative: boolean;
  readonly adapter: boolean;
} {
  const has = (key: string): boolean =>
    typeof env[key] === "string" && (env[key] as string).length > 0;
  return {
    google: has("GOOGLE_GENERATIVE_AI_API_KEY") || has("GEMINI_API_KEY"),
    legacyNative: has("OPENAI_API_KEY") || has("ANTHROPIC_API_KEY"),
    adapter: has("OLLAMA_BASE_URL"),
  };
}

/** Exit code constant kept stable for external consumers. */
export const KERNEL_EXIT_OK = EXIT_CODES.OK;
