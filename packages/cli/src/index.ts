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
 * heavy compiler machinery loads lazily per command, so `orion --version`
 * or `orion cli search` never pays for `ts-morph` / `postcss`.
 */

/** npm package name of the CLI. */
export const ORION_PACKAGE_NAME = "@orionstack/cli";

/** Version of the CLI package (mirrors the workspace release). */
export const ORION_VERSION = "0.1.0";

/** Programmatic entry options for {@link runCli}. */
export interface RunCliOptions {
  /** Invoked binary name (`orion` | `create-orion`); routes bare calls. */
  readonly binName?: string;
  /** Working directory commands operate on (defaults to process.cwd()). */
  readonly cwd?: string;
  /** Stream contract override (defaults to the real process streams). */
  readonly io?: CliIo;
  /** Harness launcher override (tests stub these; production lazy-imports). */
  readonly harness?: HarnessLaunchers;
}

/** Top-level commands recognized for bin-name routing and unknown-command triage. */
export const KNOWN_COMMANDS: readonly string[] = [
  "check",
  "cli",
  "doctor",
  "eject",
  "g",
  "generate",
  "help",
  "init",
  "mcp",
  "schema",
  "sync",
  "ui",
];

/** Injectable harness launchers (tests pass stubs; production lazy-imports). */
export interface HarnessLaunchers {
  /** Starts the Ink TUI (raw-mode interactive terminal). */
  readonly startTui: (deps: HarnessSessionDeps) => Promise<void>;
  /** Starts the readline mini session (no raw mode / `--mini`). */
  readonly startMini: (deps: HarnessSessionDeps) => Promise<void>;
  /** Starts the stdio MCP server (`orion mcp`). */
  readonly startMcp: (cwd: string, version: string) => Promise<void>;
  /** Raw-mode probe deciding TUI vs mini (defaults to the harness check). */
  readonly supportsRawMode?: () => boolean;
}

/** Kernel deps the CLI can derive from its own context. */
export interface HarnessSessionDeps {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly isExternalAgent: boolean;
}

/** Builds the full commander program (commands registered, nothing run). */
function buildProgram(options: {
  binName: string;
  commandContext: CommandContext;
  exitCode: { current: number };
  externalAgent: boolean;
  harness?: HarnessLaunchers;
}): Command {
  const { binName, commandContext, exitCode, externalAgent } = options;
  const program = new Command();
  program.name(binName);
  program.description(
    binName === "create-orion"
      ? "Scaffold a new Orion application (shorthand for `orion init`)."
      : "Orion — deterministic full-stack TypeScript application platform, schema-driven compiler, and AI-native control plane.",
  );
  program.version(ORION_VERSION, "-v, --version", "Print the Orion CLI version");
  program.showHelpAfterError("(run `orion --help` for the full command list)");
  program.configureOutput({
    writeErr: (data: string): void => commandContext.io.stderr(data),
    writeOut: (data: string): void => commandContext.io.stdout(data),
  });
  program.exitOverride();

  if (externalAgent) {
    program.addHelpText("before", AGENT_DISCOVERY_HELP);
  }

  // NOTE: guardrail flags live on LEAF commands only — commander stores
  // parsed option values on the declaring command, so a flag registered on
  // a group (`ui`) is invisible to the child action (`ui card x --json`).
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
      .description("Scaffold a complete Orion application from the next-web reference template.")
      .option("--db <db>", "Database engine: libsql | postgres")
      .option("--deploy <deploy>", "Deploy target: vercel | docker")
      .option(
        "--preset <code>",
        "Base62 preset code (decodes db, deploy, style, theme, font, radius)",
      )
      .option(
        "--prompt <text>",
        "Natural-language prefill (DecisionModelV4 when keyed, deterministic offline otherwise)",
      )
      .option("--yes", "Accept defaults without interactive prompts", false)
      .option("--no-install", "Skip `pnpm install` after scaffolding"),
  );
  init.action(async (name: string | undefined, opts: Record<string, unknown>) => {
    const mod = await import("./commands/init.js");
    exitCode.current = await mod.runInit(
      {
        db: opts["db"] as string | undefined,
        deploy: opts["deploy"] as string | undefined,
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        json: opts["json"] === true,
        name: name === undefined ? undefined : String(name),
        noInstall: opts["install"] === false,
        overwrite: opts["overwrite"] === true,
        preset: opts["preset"] as string | undefined,
        prompt: opts["prompt"] as string | undefined,
        yes: opts["yes"] === true,
      },
      commandContext,
    );
  });

  // ── orion g feature <name> ──────────────────────────────────────────
  const generate = withHelp(
    program
      .command("g")
      .alias("generate")
      .description("Generate Orion artifacts (features today; more lands in Sprint 3)."),
  );
  const feature = withHelp(
    guardrailOptions(
      generate
        .command("feature <name>")
        .description("Generate the full CRUD vertical slice for a feature and refresh sync."),
    )
      .option(
        "--fields <spec>",
        'Field grammar: "title:text,amountCents:integer,status:enum(open|paid)"',
      )
      .option("--roles <roles>", "Comma-separated roles allowed by the feature", "user")
      .option("--tenant", "Scope the feature to the current tenant", false)
      .option("--no-form", "Skip the form layer")
      .option("--no-table", "Skip the table layer")
      .option("--no-mcp", "Skip MCP tool generation"),
  );
  feature.action(async (name: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/generate.js");
    exitCode.current = await mod.runGenerate(
      String(name),
      {
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        fields: opts["fields"] as string | undefined,
        json: opts["json"] === true,
        noForm: opts["form"] === false,
        noMcp: opts["mcp"] === false,
        noTable: opts["table"] === false,
        overwrite: opts["overwrite"] === true,
        roles: opts["roles"] as string | undefined,
        tenant: opts["tenant"] === true,
      },
      commandContext,
    );
  });

  // ── orion ui table|card ───────────────────────────────────────────
  const ui = withHelp(
    program.command("ui").description("Generate standalone styled UI surfaces (table, card)."),
  );
  const uiTable = withHelp(
    guardrailOptions(
      ui
        .command("table <name>")
        .description("Generate a server-paginated, TanStack-powered table surface."),
    )
      .option("--columns <spec>", 'Column grammar: "id:mono,name:text,status:status"')
      .option("--preset <preset>", "Table preset: vercel-mono | admin-bulk-crud | compact-list")
      .option("--csv", "Add CSV export", false)
      .option("--bulk", "Add bulk row selection", false)
      .option("--row-actions <actions>", "Comma-separated row actions: view, edit, delete")
      .option("--no-pagination", "Disable server pagination")
      .option(
        "--prompt <text>",
        "Natural-language configuration (archetype search + bounded decide, offline fallback)",
      ),
  );
  uiTable.action(async (name: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/ui.js");
    exitCode.current = await mod.runUi(
      "table",
      String(name),
      {
        bulk: opts["bulk"] === true,
        columns: opts["columns"] as string | undefined,
        csv: opts["csv"] === true,
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        json: opts["json"] === true,
        noPagination: opts["pagination"] === false,
        overwrite: opts["overwrite"] === true,
        preset: opts["preset"] as string | undefined,
        prompt: opts["prompt"] as string | undefined,
        rowActions: opts["rowActions"] as string | undefined,
      },
      commandContext,
    );
  });
  const uiCard = withHelp(
    guardrailOptions(
      ui
        .command("card <name>")
        .description("Generate a styled card surface with design-token merging."),
    )
      .option("--preset <preset>", "Card preset: vercel-mono | apple-editorial | linear-dark")
      .option("--gradient <gradient>", "Gradient accent: none | warm-glass | cool-glass")
      .option("--font <font>", "Font pairing: geist | inter-tight | mono")
      .option("--radius <radius>", "Corner radius token: md | lg | xl | 2xl")
      .option("--media-aspect <aspect>", "Media aspect: none | 16:9 | 4:3 | 1:1")
      .option("--actions <actions>", "Comma-separated actions: bookmark, share, read-more, edit")
      .option(
        "--prompt <text>",
        "Natural-language configuration (archetype search + bounded decide, offline fallback)",
      ),
  );
  uiCard.action(async (name: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/ui.js");
    exitCode.current = await mod.runUi(
      "card",
      String(name),
      {
        actions: opts["actions"] as string | undefined,
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        font: opts["font"] as string | undefined,
        gradient: opts["gradient"] as string | undefined,
        json: opts["json"] === true,
        mediaAspect: opts["mediaAspect"] as string | undefined,
        overwrite: opts["overwrite"] === true,
        preset: opts["preset"] as string | undefined,
        prompt: opts["prompt"] as string | undefined,
        radius: opts["radius"] as string | undefined,
      },
      commandContext,
    );
  });

  // ── orion sync ──────────────────────────────────────────────────────
  const sync = withHelp(
    guardrailOptions(
      program
        .command("sync")
        .description(
          "Regenerate .orion registries, repin the MCP lockfile, diff the schema snapshot.",
        ),
    ),
  );
  sync.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/sync.js");
    exitCode.current = await mod.runSyncCommand(
      {
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        json: opts["json"] === true,
        overwrite: opts["overwrite"] === true,
      },
      commandContext,
    );
  });

  // ── orion cli search <query> ────────────────────────────────────────
  const cli = withHelp(
    program
      .command("cli")
      .description("Agent-facing discovery utilities (offline registry search)."),
  );
  const search = withHelp(
    cli
      .command("search [query]")
      .description("Ranked offline capability search — run this before guessing flags.")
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

  // ── orion schema <id> ───────────────────────────────────────────────
  const schema = withHelp(
    program
      .command("schema <id>")
      .description("Dump the exact JSON Schema input contract for one capability.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  schema.action(async (id: string, opts: Record<string, unknown>) => {
    const mod = await import("./commands/schema.js");
    exitCode.current = await mod.runSchema(
      String(id),
      { json: opts["json"] === true },
      commandContext,
    );
  });

  // ── orion check [path] ──────────────────────────────────────────────
  const check = withHelp(
    program
      .command("check [path]")
      .description(
        "Security + quality gate: 7 static rules, dep audit, MCP lock integrity, then oxlint/oxfmt/tsc/vitest.",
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

  // ── orion mcp ───────────────────────────────────────────────────────
  const mcp = withHelp(
    program
      .command("mcp")
      .description(
        "Run the Orion MCP server over stdio: 6 deterministic tools (search, schema, inspect, compile, sync, check). stdout carries ONLY JSON-RPC frames.",
      ),
  );
  mcp.action(async () => {
    const launchers = options.harness ?? (await resolveHarness(commandContext.cwd, ORION_VERSION));
    await launchers.startMcp(commandContext.cwd, ORION_VERSION);
    exitCode.current = EXIT_CODES.OK;
  });

  // ── orion doctor ────────────────────────────────────────────────────
  const doctor = withHelp(
    program
      .command("doctor")
      .description("Diagnose the runtime environment and project health.")
      .option("--json", "Emit the machine envelope on stdout", false),
  );
  doctor.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/doctor.js");
    exitCode.current = await mod.runDoctor({ json: opts["json"] === true }, commandContext);
  });

  // ── orion eject ─────────────────────────────────────────────────────
  const eject = withHelp(
    guardrailOptions(
      program
        .command("eject")
        .description("Inline Orion runtime helpers into the project (removes lock-in).")
        .option("--yes", "Skip the interactive confirmation gate", false),
    ),
  );
  eject.action(async (opts: Record<string, unknown>) => {
    const mod = await import("./commands/eject.js");
    exitCode.current = await mod.runEjectCommand(
      {
        diff: opts["diff"] === true,
        dryRun: opts["dryRun"] === true,
        json: opts["json"] === true,
        overwrite: opts["overwrite"] === true,
        yes: opts["yes"] === true,
      },
      commandContext,
    );
  });

  return program;
}

/** Lazily resolves the real harness launchers (importable injectable). */
async function resolveHarness(cwd: string, version: string): Promise<HarnessLaunchers> {
  const harness = await import("@orionstack/harness");
  void cwd;
  void version;
  return {
    supportsRawMode: () => harness.supportsRawMode(),
    startMcp: async (sessionCwd, sessionVersion) => {
      await harness.startOrionMcpStdio({
        cwd: sessionCwd,
        ...(sessionVersion === undefined ? {} : { version: sessionVersion }),
      });
    },
    startMini: async (deps) => {
      await harness.launchMini(deps);
    },
    startTui: async (deps) => {
      await harness.launchTui({ deps });
    },
  };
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
  // `orion --mini` forces the readline session; strip it before parsing.
  const miniRequested = argvList.includes("--mini");
  argvList = argvList.filter((arg) => arg !== "--mini");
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
    harness: options.harness,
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
    // The harness lazy-import happens ONLY on the interactive paths — the
    // non-interactive fail-fast must never pay for ink/react/WASM loading.
    if (!miniRequested && !ctx.isInteractive) {
      const error = missingFlags(
        binName === "create-orion"
          ? "create-orion requires a project name."
          : "No command provided. Non-interactive callers must pass an explicit command (or run `orion mcp` for agent sessions).",
        {
          agentId: ctx.agentId,
          suggestedCommand: "orion --help",
        },
        "orion --help",
      );
      return emitFailure(io, { error, interactive: ctx.isInteractive, jsonRequested });
    }
    const launchers = options.harness ?? (await resolveHarness(cwd, ORION_VERSION));
    const sessionDeps: HarnessSessionDeps = {
      cwd,
      env: io.env,
      isExternalAgent: ctx.isExternalAgent,
    };
    if (miniRequested) {
      await launchers.startMini(sessionDeps);
      return EXIT_CODES.OK;
    }
    const probe =
      launchers.supportsRawMode ?? (await import("@orionstack/harness")).supportsRawMode;
    if (probe()) {
      await launchers.startTui(sessionDeps);
    } else {
      await launchers.startMini(sessionDeps);
    }
    return EXIT_CODES.OK;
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
