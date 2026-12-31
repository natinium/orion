import { AGENT_DISCOVERY_HELP, detectAgentContext, EXIT_CODES, OrionError } from "@orionstack/core";
import { Command, CommanderError } from "commander";
import { missingFlags } from "./command-context";
import type { CommandContext } from "./command-context";
import { createProcessIo, emitFailure } from "./io";
import type { CliIo } from "./io";
import { loadInteractivePrompts } from "./prompts";

/**
 * @orionstack/cli — the `orion` and `create-orion` command-line binaries.
 *
 * Stream contract (`io.ts`), exit codes (`@orionstack/core`), and agent
 * discovery (`AGENT_DISCOVERY_HELP`) are shared across every command. All
 * heavy machinery loads lazily per command, so `orion --version` or
 * `orion cli search` never pays for `ts-morph` / `postcss`.
 */

/** npm package name of the CLI. */
export const ORION_PACKAGE_NAME = "@orionstack/cli";

/** Version of the CLI package (mirrors the workspace release). */
export const ORION_VERSION = "0.1.0";

/**
 * The 3-command fast path printed in every `--help` — the exact sequence a
 * coding harness (Claude Code, Cursor, Antigravity, OpenCode, Codex)
 * invoked in an empty folder must follow, in seconds instead of 15
 * exploratory turns (Task 10D STEP 5 dogfood fix).
 */
const QUICKSTART_WORKFLOW_HELP = `
Quickstart — one-time setup, then the 4-command fast path:

  Setup (once per machine):
    orion key "YOUR_GEMINI_API_KEY"      # BYOK: OS keychain / 0600 file, no env vars
    orion key test                       # live smoke against the decision engine
    orion skill install                  # teach every coding agent the fast path

  Fast path (in any empty folder — run these four commands in order):
    1. orion init . --yes --json         # official create-next-app scaffold (+ orion init <name>)
    2. orion dev start --open --json     # background dev server + opens your browser, returns at once
    3. orion build "<prompt>" --json     # ONE command: Decisions + shadcn + JSX + verification
    4. orion check --json                # security + quality gates (lint/format/tsc/vitest)

  Optional deep option inspection (never required):
    orion cli search "<query>"           # ranked offline option registry search
    orion schema <key>                   # one option's Google/AI-SDK question schema
`;

/** Programmatic entry options for {@link runCli}. */
export interface RunCliOptions {
  /** Invoked binary name (`orion` | `create-orion`); routes bare calls. */
  readonly binName?: string;
  /** Working directory commands operate on (defaults to process.cwd()). */
  readonly cwd?: string;
  /** Stream contract override (defaults to the real process streams). */
  readonly io?: CliIo;
}

/** Top-level commands recognized for bin-name routing and unknown-command triage. */
export const KNOWN_COMMANDS: readonly string[] = [
  "adapters",
  "build",
  "check",
  "cli",
  "decide",
  "dev",
  "do",
  "inspect",
  "route",
  "style",
  "patch",
  "recipe",
  "doctor",
  "help",
  "init",
  "key",
  "schema",
  "skill",
];

/** Builds the full commander program (commands registered, nothing run). */
function buildProgram(options: {
  binName: string;
  commandContext: CommandContext;
  exitCode: { current: number };
  externalAgent: boolean;
}): Command {
  const { binName, commandContext, exitCode, externalAgent } = options;
  const program = new Command();
  program.name(binName);
  program.description(
    binName === "create-orion"
      ? "Scaffold a new Orion application (shorthand for `orion init`)."
      : "Orion — decision-model-powered UI compiler for existing coding harnesses.",
  );
  program.version(ORION_VERSION, "-v, --version", "Print the Orion CLI version");
  program.showHelpAfterError("(run `orion --help` for the full command list)");
  program.addHelpText("after", QUICKSTART_WORKFLOW_HELP);
  program.configureOutput({
    writeErr: (data: string): void => commandContext.io.stderr(data),
    writeOut: (data: string): void => commandContext.io.stdout(data),
  });
  program.exitOverride();

  if (externalAgent) {
    program.addHelpText("before", AGENT_DISCOVERY_HELP);
  }

  const guardrailOptions = (command: Command): Command =>
    command
      .option("--dry-run", "Preview planned writes without touching disk", false)
      .option("--diff", "Implies --dry-run and prints per-file unified diffs", false)
      .option("--overwrite", "Overwrite conflicting user-owned files", false)
      .option("--json", "Emit the machine envelope on stdout", false);

  const withHelp = (command: Command): Command => {
    if (externalAgent) {
      command.addHelpText("before", AGENT_DISCOVERY_HELP);
    }
    return command;
  };

  // ── orion init [name] ───────────────────────────────────────────────
  const init = withHelp(
    guardrailOptions(program.command("init [name]"))
      .description("Scaffold a clean Next.js base canvas (zero Orion runtime deps).")
      .option("--yes", "Accept defaults without interactive prompts", false)
      .option("--no-install", "Skip `pnpm install` after scaffolding")
      .option(
        "--open",
        "After scaffolding: boot the dev server detached and open the browser (CI-safe)",
        false,
      ),
  );
  init.action(async (name: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/init.js");
    exitCode.current = await mod.runInit(
      {
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        json: opts["json"] === true,
        name: name === undefined ? undefined : String(name),
        noInstall: opts["install"] === false,
        open: opts["open"] === true,
        overwrite: opts["overwrite"] === true,
        yes: opts["yes"] === true,
      },
      commandContext,
    );
  });

  // ── orion adapters sync ─────────────────────────────────────────────
  const adapters = withHelp(
    program
      .command("adapters")
      .description("Per-library option reflectors (shadcn, Tailwind v4, TanStack, Next.js)."),
  );
  const adaptersSync = withHelp(
    guardrailOptions(
      adapters
        .command("sync")
        .description("Reflect real installed-library options into .orion/options.json."),
    ).option("--online", "Live-refresh shadcn preset axes from the installed CLI", false),
  );
  adaptersSync.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/adapters-sync.js");
    exitCode.current = await mod.runAdaptersSync(
      {
        json: opts["json"] === true,
        online: opts["online"] === true,
      },
      commandContext,
    );
  });

  // ── orion cli search <query> ────────────────────────────────────────
  // ── orion do / style / patch (Task 12B STEP 4: universal intent + surgical) ──
  const doCommand = withHelp(
    program
      .command("do [intent]")
      .description(
        "Universal intent execution: perceive -> 2-level intent tree -> HTN plan -> execute (requires `orion key set google`).",
      )
      .option("--json", "Compact machine envelope on stdout", false)
      .option("--verbose", "Full telemetry (facts, eligible branches/actions)", false)
      .option("--route <path>", "Route passthrough for surface_create actions")
      .option("--props <json>", "Props passthrough for patch actions")
      .option("--spec <jsonOrFile>", "Spec passthrough for surface actions")
      .option("--dry-run", "Plan + surgical preview without writing", false),
  );
  doCommand.action(async (intent: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/do.js");
    exitCode.current = await mod.runDo(
      {
        intent: intent === undefined ? undefined : String(intent),
        json: opts["json"] === true,
        verbose: opts["verbose"] === true,
        route: typeof opts["route"] === "string" ? String(opts["route"]) : undefined,
        props: typeof opts["props"] === "string" ? String(opts["props"]) : undefined,
        spec: typeof opts["spec"] === "string" ? String(opts["spec"]) : undefined,
        dryRun: opts["dry-run"] === true,
      },
      commandContext,
    );
  });
  const style = withHelp(
    guardrailOptions(
      program
        .command("style [intent]")
        .description(
          "Surgical re-theme of an EXISTING app (CSS custom properties only — zero TSX edits).",
        ),
    ),
  );
  style.action(async (intent: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/surgical.js");
    exitCode.current = await mod.runStyle(
      {
        intent: intent === undefined ? undefined : String(intent),
        mode: typeof opts["mode"] === "string" ? String(opts["mode"]) : undefined,
        radius: typeof opts["radius"] === "string" ? String(opts["radius"]) : undefined,
        dryRun: opts["dry-run"] === true,
        diff: opts["diff"] === true,
        json: opts["json"] === true,
      },
      commandContext,
    );
  });
  const patch = withHelp(
    guardrailOptions(
      program
        .command("patch [intent]")
        .description(
          "Surgical AST insertion into a discovered InsertionSlot (zero whole-file overwrites).",
        ),
    ),
  );
  patch.action(async (intent: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/surgical.js");
    exitCode.current = await mod.runPatch(
      {
        intent: intent === undefined ? undefined : String(intent),
        route: typeof opts["route"] === "string" ? String(opts["route"]) : undefined,
        component: typeof opts["component"] === "string" ? String(opts["component"]) : undefined,
        slotIndex: typeof opts["slot"] === "string" ? String(opts["slot"]) : undefined,
        props: typeof opts["props"] === "string" ? String(opts["props"]) : undefined,
        prepend: opts["prepend"] === true,
        bumpGridCols: opts["bump-grid-cols"] === true,
        dryRun: opts["dry-run"] === true,
        diff: opts["diff"] === true,
        json: opts["json"] === true,
      },
      commandContext,
    );
  });

  // ── orion inspect + route list (Task 12A STEP 2: zero-AI perception) ──
  const inspect = withHelp(
    program
      .command("inspect")
      .description(
        "Perceive the repo (zero AI tokens): conventions, routes, components, insertion slots.",
      )
      .option("--json", "Emit the machine envelope on stdout", false)
      .option("--save", "Persist the .orion/graph.json incremental cache", false),
  );
  inspect.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/inspect.js");
    exitCode.current = await mod.runInspect(
      { json: opts["json"] === true, save: opts["save"] === true },
      commandContext,
    );
  });
  const route = withHelp(
    program.command("route").description("App Router route discovery and registry."),
  );
  const routeList = withHelp(
    route
      .command("list")
      .description("List discovered App Router pages + the shared APP_ROUTES registry.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  routeList.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/inspect.js");
    exitCode.current = await mod.runRouteList({ json: opts["json"] === true }, commandContext);
  });

  const cli = withHelp(
    program
      .command("cli")
      .description("Agent-facing discovery utilities (offline option registry search)."),
  );
  const search = withHelp(
    cli
      .command("search [query]")
      .description("Ranked offline option search — run this before guessing flags.")
      .option("--json", "Emit the machine envelope on stdout", false)
      .option("--limit <n>", "Maximum results (default 5)"),
  );
  search.action(async (query: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/cli-search.js");
    const rawLimit = opts["limit"];
    exitCode.current = await mod.runCliSearch(
      query === undefined ? undefined : String(query),
      {
        json: opts["json"] === true,
        // Commander delivers option values as strings; parse defensively.
        limit: typeof rawLimit === "string" ? Number.parseInt(rawLimit, 10) : undefined,
      },
      commandContext,
    );
  });

  // ── orion recipe <list|inspect|run> ────────────────────────────────
  const recipe = withHelp(
    program
      .command("recipe")
      .description(
        "Tool-agnostic recipe library: list, inspect, and run the built-in capability-sandboxed recipes.",
      ),
  );
  const recipeList = withHelp(
    recipe
      .command("list")
      .description("List discovered recipes with their hierarchical targets and capabilities.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  recipeList.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/recipe.js");
    exitCode.current = await mod.runRecipeList({ json: opts["json"] === true }, commandContext);
  });
  const recipeInspect = withHelp(
    recipe
      .command("inspect <id>")
      .description("Dump one recipe's full target/step/verify contract.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  recipeInspect.action(async (id: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/recipe.js");
    exitCode.current = await mod.runRecipeInspect(
      String(id),
      { json: opts["json"] === true },
      commandContext,
    );
  });
  const recipeRun = withHelp(
    recipe
      .command("run <id>")
      .description("Execute one recipe's matching target with sandbox + verify[] gates.")
      .option("--dry-run", "Compose the plan without executing anything", false)
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  recipeRun.action(async (id: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/recipe.js");
    exitCode.current = await mod.runRecipeRun(
      String(id),
      { json: opts["json"] === true, dryRun: opts["dry-run"] === true },
      commandContext,
    );
  });

  // ── orion schema <key> ──────────────────────────────────────────────
  const schema = withHelp(
    program
      .command("schema <key>")
      .description("Dump the Google/AI-SDK question schema for one reflected option key.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  schema.action(async (key: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/schema.js");
    exitCode.current = await mod.runSchema(
      String(key),
      { json: opts["json"] === true },
      commandContext,
    );
  });

  // ── orion check [path] ──────────────────────────────────────────────
  const check = withHelp(
    program
      .command("check [path]")
      .description(
        "Security + quality gate: static rules, dep audit, then oxlint/oxfmt/tsc/vitest.",
      )
      .option("--json", "Emit the machine envelope on stdout", false)
      .option("--skip-lint", "Skip oxlint + oxfmt stages", false)
      .option("--skip-typecheck", "Skip the tsc stage", false)
      .option("--skip-tests", "Skip the vitest stage", false)
      .option("--e2e", "Also run the playwright stage", false)
      .option("--quiet", "Suppress human diagnostics on stderr", false),
  );
  check.action(async (path: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/check.js");
    exitCode.current = await mod.runCheck(
      path === undefined ? undefined : String(path),
      {
        e2e: opts["e2e"] === true,
        json: opts["json"] === true,
        quiet: opts["quiet"] === true,
        skipLint: opts["skipLint"] === true,
        skipTests: opts["skipTests"] === true,
        skipTypecheck: opts["skipTypecheck"] === true,
      },
      commandContext,
    );
  });

  // ── orion key "<KEY>" / <set|status|remove|test> [provider] ───────────
  // The root command doubles as the ergonomic shorthand: `orion key "<KEY>"`
  // stores the key under the default provider (`google`) with zero env vars
  // and zero subcommand ceremony — the exact surface a coding agent or a
  // fresh user reaches for. Bare `orion key` falls back to a status readout.
  const key = withHelp(
    program
      .command("key [apiKey]")
      .description(
        'BYOK keystore: `orion key "<KEY>"` stores the decision-model API key once per machine (env → OS keychain → 0600 file).',
      ),
  );
  key.action(async (apiKey: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/key.js");
    if (apiKey === undefined) {
      // Bare `orion key` → status readout (fast, non-destructive).
      exitCode.current = await mod.runKey(
        "status",
        undefined,
        { json: opts["json"] === true },
        commandContext,
      );
      return;
    }
    const keyLiteral = String(apiKey);
    if (keyLiteral.toLowerCase() === "google") {
      throw new OrionError(
        '`orion key google` would store the literal provider name as a key. Use `orion key set google` (masked prompt) or quote the actual key: `orion key "<KEY>"`.',
        {
          code: "MISSING_REQUIRED_FLAGS",
          exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
          fixCommand: 'orion key "<KEY>"',
        },
      );
    }
    exitCode.current = await mod.runKey(
      "set",
      "google",
      { json: opts["json"] === true, apiKeyArg: keyLiteral },
      commandContext,
    );
  });
  const keySet = withHelp(
    key
      .command("set [provider] [apiKey]")
      .description(
        'Store the key: `orion key set google "<KEY>"`, `orion key set` (masked prompt), or piped stdin; never echoed.',
      )
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  keySet.action(
    async (
      provider: string | undefined,
      apiKey: string | undefined,
      opts: Record<string, unknown>,
    ) => {
      const mod = await import("./commands/key.js");
      // `orion key set "<KEY>"` — provider omitted and the first token
      // plausibly IS the key literal (≥20 key-shaped chars, no spaces): store
      // it under the default provider instead of failing provider validation.
      // Anything short/provider-shaped (e.g. `openai`) keeps the strict
      // unknown-provider error.
      if (
        apiKey === undefined &&
        provider !== undefined &&
        provider.toLowerCase() !== "google" &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{19,}$/.test(provider)
      ) {
        exitCode.current = await mod.runKey(
          "set",
          "google",
          { json: opts["json"] === true, apiKeyArg: String(provider) },
          commandContext,
        );
        return;
      }
      exitCode.current = await mod.runKey(
        "set",
        provider === undefined ? undefined : String(provider),
        {
          json: opts["json"] === true,
          ...(apiKey === undefined ? {} : { apiKeyArg: String(apiKey) }),
        },
        commandContext,
      );
    },
  );
  const keyStatus = withHelp(
    key
      .command("status [provider]")
      .description("Report keystore readiness (never prints key bytes).")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  keyStatus.action(async (provider: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/key.js");
    exitCode.current = await mod.runKey(
      "status",
      provider === undefined ? undefined : String(provider),
      { json: opts["json"] === true },
      commandContext,
    );
  });
  const keyRemove = withHelp(
    key
      .command("remove [provider]")
      .description("Remove the stored key from every persistent keystore tier.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  keyRemove.action(async (provider: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/key.js");
    exitCode.current = await mod.runKey(
      "remove",
      provider === undefined ? undefined : String(provider),
      { json: opts["json"] === true },
      commandContext,
    );
  });
  const keyTest = withHelp(
    key
      .command("test [provider]")
      .description("Send a real 1-question noul ping to gemini-decision-2 (requires a key).")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  keyTest.action(async (provider: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/key.js");
    exitCode.current = await mod.runKey(
      "test",
      provider === undefined ? undefined : String(provider),
      { json: opts["json"] === true },
      commandContext,
    );
  });

  // ── orion build [prompt] ────────────────────────────────────────────
  const build = withHelp(
    guardrailOptions(
      program
        .command("build [prompt]")
        .description(
          "Bounded Decision Loop build: decide → compile → verify (requires `orion key set google`).",
        )
        .option("--max-steps <n>", "Loop iteration bound (default 8, hard cap 10)")
        .option("--no-install", "Skip `pnpm install` after dependency merges")
        .option(
          "--open",
          "Boot the dev server on a free port and open the browser for the live waves",
          false,
        )
        .option("--port <n>", "Dev-server port for --watch (default 3000)")
        .option(
          "--progressive",
          "Progressive live build: flush 4 compilable HMR waves (auto-on while a dev server is live)",
        )
        .option("--spec <jsonOrFile>", "Typed UI spec (inline JSON or file) — bypasses extraction")
        .option(
          "--verbose",
          "Full --json telemetry (raw answers, worker scores, orchestrator log)",
          false,
        )
        .option(
          "--route <path>",
          "Multi-page slice: /orders -> <appDir>/orders/page.tsx + shared nav (homepage is protected without it)",
        )
        .option(
          "--restyle",
          "Restyle an EXISTING shadcn theme (default: respect the repo's components.json)",
          false,
        )
        .option("--watch", "Boot `orion dev` and health-probe every iteration", false)
        .option(
          "--context <jsonOrFile>",
          "RichContextPacket (inline JSON or file) — brand mood, audience, visual direction for the Wave 0 worker selection",
        )
        .option(
          "--workers <commaList>",
          "Explicit specialist-worker override (skips Wave 0 scoring; e.g. style-theme,ui-tree)",
        ),
    ),
  );
  build.action(async (prompt: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/build.js");
    const rawPort = opts["port"];
    const rawSteps = opts["maxSteps"];
    exitCode.current = await mod.runBuild(
      prompt === undefined ? undefined : String(prompt),
      {
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        route: typeof opts["route"] === "string" ? String(opts["route"]) : undefined,
        restyle: opts["restyle"] === true,
        verbose: opts["verbose"] === true,
        json: opts["json"] === true,
        maxSteps: typeof rawSteps === "string" ? Number.parseInt(rawSteps, 10) : undefined,
        noInstall: opts["install"] === false,
        open: opts["open"] === true,
        overwrite: opts["overwrite"] === true,
        port: typeof rawPort === "string" ? Number.parseInt(rawPort, 10) : undefined,
        // Commander: --progressive → true, --no-progressive → false, neither → undefined.
        progressive: typeof opts["progressive"] === "boolean" ? opts["progressive"] : undefined,
        spec: typeof opts["spec"] === "string" ? String(opts["spec"]) : undefined,
        watch: opts["watch"] === true,
        context: typeof opts["context"] === "string" ? String(opts["context"]) : undefined,
        workers: typeof opts["workers"] === "string" ? String(opts["workers"]) : undefined,
      },
      commandContext,
    );
  });

  // ── orion decide [prompt] ───────────────────────────────────────────
  const decide = withHelp(
    program
      .command("decide [prompt]")
      .description("Single-pass decision query over the narrowed real options (requires a key).")
      .option(
        "--categories <list>",
        "Comma-separated narrowing categories (default: all decision categories)",
      )
      .option("--json", "Emit the machine envelope on stdout", false)
      .option("--max-questions <n>", "Narrowing cap (default 25, max 35)"),
  );
  decide.action(async (prompt: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/decide.js");
    const rawMax = opts["maxQuestions"];
    exitCode.current = await mod.runDecide(
      prompt === undefined ? undefined : String(prompt),
      {
        categories: typeof opts["categories"] === "string" ? String(opts["categories"]) : undefined,
        json: opts["json"] === true,
        maxQuestions: typeof rawMax === "string" ? Number.parseInt(rawMax, 10) : undefined,
      },
      commandContext,
    );
  });

  // ── orion dev / dev start|stop|status ────────────────────────────────
  const dev = withHelp(
    program
      .command("dev")
      .description(
        "Foreground dev server (Ctrl-C stops). Subcommands: `dev start --open` (detached, returns at once), `dev stop`, `dev status`.",
      )
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  dev.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/dev.js");
    const rawPort = opts["port"];
    exitCode.current = await mod.runDev(
      {
        json: opts["json"] === true,
        port: typeof rawPort === "string" ? Number.parseInt(rawPort, 10) : undefined,
      },
      commandContext,
    );
  });
  const devStart = withHelp(
    dev
      .command("start")
      .description(
        "Boot the dev server DETACHED (pid file + .orion/dev.log), poll until 200, optionally open the browser, return immediately — agents never hang.",
      )
      .option("--json", "Emit the machine envelope on stdout", false)
      .option("--open", "Open the OS default browser at the dev URL (skipped under CI=true)", false)
      .option("--port <n>", "Preferred port (auto-advances to the next free port when busy)")
      .option(
        "--strict-port",
        "Refuse to advance to the next free port — fail with PORT_IN_USE instead",
        false,
      ),
  );
  devStart.action(async (opts: Record<string, unknown>, cmd: Command) => {
    const mod = await import("./commands/dev.js");
    const rawPort = opts["port"];
    // Commander consumes `--json` at the dev PARENT level — merge both opts
    // maps so `orion dev start --json` and `orion dev --json start` both work.
    const json = opts["json"] === true || cmd.parent?.opts()["json"] === true;
    exitCode.current = await mod.runDevStart(
      {
        json,
        open: opts["open"] === true,
        port: typeof rawPort === "string" ? Number.parseInt(rawPort, 10) : undefined,
        strictPort: opts["strictPort"] === true,
      },
      commandContext,
    );
  });
  const devStop = withHelp(
    dev
      .command("stop")
      .description("Kill the detached dev-server process tree and remove .orion/dev.pid.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  devStop.action(async (opts: Record<string, unknown>, cmd: Command) => {
    const mod = await import("./commands/dev.js");
    exitCode.current = await mod.runDevStop(
      { json: opts["json"] === true || cmd.parent?.opts()["json"] === true },
      commandContext,
    );
  });
  const devStatus = withHelp(
    dev
      .command("status")
      .description("Report the detached dev server: pid liveness + HTTP health probe.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  devStatus.action(async (opts: Record<string, unknown>, cmd: Command) => {
    const mod = await import("./commands/dev.js");
    exitCode.current = await mod.runDevStatus(
      { json: opts["json"] === true || cmd.parent?.opts()["json"] === true },
      commandContext,
    );
  });

  // ── orion skill install ──────────────────────────────────────────────
  const skill = withHelp(
    program
      .command("skill")
      .description("Agent skill-guide management (SKILL.md fast-path installation)."),
  );
  const skillInstall = withHelp(
    skill
      .command("install")
      .description(
        "Copy the bundled SKILL.md into ~/.agents/skills/orion/ and ~/.claude/skills/orion/ so any agent knows the 4-step workflow on turn 1.",
      )
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  skillInstall.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/skill.js");
    exitCode.current = await mod.runSkillInstall({ json: opts["json"] === true }, commandContext);
  });

  // ── orion doctor ────────────────────────────────────────────────────
  const doctor = withHelp(
    program
      .command("doctor")
      .description("Diagnose the runtime environment, provider keys, and base-canvas health.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  doctor.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/doctor.js");
    exitCode.current = await mod.runDoctor({ json: opts["json"] === true }, commandContext);
  });

  return program;
}

/** Maps CommanderError codes to Orion exit codes with the stream contract. */
function handleCommanderError(
  error: CommanderError,
  io: CliIo,
  interactive: boolean,
  jsonRequested: boolean,
): number {
  if (error.code === "commander.helpDisplayed" || error.code === "commander.version") {
    return EXIT_CODES.OK;
  }
  if (error.code === "commander.help") {
    return EXIT_CODES.RUNTIME_ERROR;
  }
  const wrapped = new OrionError(error.message, {
    code: "MISSING_REQUIRED_FLAGS",
    details: { commanderCode: error.code },
    exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    fixCommand: "orion --help",
  });
  return emitFailure(io, { error: wrapped, interactive, jsonRequested });
}

/** Concise interactive bare-invocation banner (v3: no custom TUI). */
function printSessionBanner(io: CliIo, binName: string, externalAgent: boolean): void {
  if (externalAgent) {
    io.stderr(AGENT_DISCOVERY_HELP);
  }
  io.stderr(
    [
      `Orion v${ORION_VERSION} — decision-model-powered UI compiler for coding harnesses.`,
      "",
      "Quickstart:",
      `  ${binName} init my-app          Scaffold the clean Next.js base canvas`,
      `  ${binName} key set google       Store the decision-model API key once (BYOK keystore)`,
      `  ${binName} build "<prompt>"     Decision-loop UI assembly`,
      `  ${binName} cli search "<query>" Search reflected library options`,
      `  ${binName} check                Security + quality gate`,
      "",
      "External harnesses: read AGENTS.md and drive Orion through shell commands with --json flags.",
      "",
    ].join("\n"),
  );
}

/**
 * Programmatic CLI entry: parses `argv` (without node/script) and returns
 * the exit code. The binary entry (`bin.ts`) delegates here; tests call it
 * directly with buffered IO.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const io = options.io ?? createProcessIo();
  const cwd = options.cwd ?? process.cwd();
  const binName = options.binName ?? "orion";
  const ctx = detectAgentContext(io.env, io.isTTY);

  let argvList = [...argv];
  if (binName === "create-orion") {
    const first = argvList[0];
    if (first === undefined || !KNOWN_COMMANDS.includes(first)) {
      // `npx create-orion@latest ...` routes straight to `init`.
      argvList = ["init", ...argvList];
    }
  }

  const jsonRequested = argvList.includes("--json");
  const exitCode = { current: EXIT_CODES.OK };
  const commandContext: CommandContext = {
    ctx,
    cwd,
    io,
    prompts: {
      get: async () => loadInteractivePrompts(),
    },
  };
  const program = buildProgram({
    binName,
    commandContext,
    exitCode,
    externalAgent: ctx.isExternalAgent,
  });

  const first = argvList[0];
  if (first === undefined || first.startsWith("-")) {
    if (first === "--version" || first === "-v") {
      io.stdout(`${ORION_VERSION}\n`);
      return EXIT_CODES.OK;
    }
    if (first === "--help" || first === "-h") {
      // outputHelp runs the full help-event flow (including the injected
      // AGENT_DISCOVERY_HELP section) and routes through writeOut → stdout.
      program.outputHelp();
      return EXIT_CODES.OK;
    }
    // Bare `orion`: interactive callers get the concise banner (v3 has no
    // custom TUI — external harnesses drive Orion through --json commands).
    if (ctx.isInteractive && !jsonRequested) {
      printSessionBanner(io, binName, ctx.isExternalAgent);
      return EXIT_CODES.OK;
    }
    const error = missingFlags(
      binName === "create-orion"
        ? "create-orion requires a project name."
        : "No command provided. Non-interactive callers must pass an explicit command (run `orion --help` for the list).",
      {
        agentId: ctx.agentId,
        suggestedCommand: "orion --help",
      },
      "orion --help",
    );
    return emitFailure(io, { error, interactive: ctx.isInteractive, jsonRequested });
  }
  if (!KNOWN_COMMANDS.includes(first)) {
    const error = missingFlags(`Unknown command "${first}".`, {
      available: KNOWN_COMMANDS.filter((name) => name !== "help"),
      suggestedCommand: "orion --help",
    });
    return emitFailure(io, { error, interactive: ctx.isInteractive, jsonRequested });
  }

  try {
    await program.parseAsync(argvList, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      return handleCommanderError(error, io, ctx.isInteractive, jsonRequested);
    }
    return emitFailure(io, { error, interactive: ctx.isInteractive, jsonRequested });
  }
  return exitCode.current;
}
