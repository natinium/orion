import type { Experimental_DecisionModelV4 } from "@ai-sdk/provider";
import {
  configureUiComponent,
  planBlueprint,
  pruneInitQuestionsOffline,
  pruneInitQuestions,
  resolveDecisionModel,
  type DecisionModelResolution,
} from "@orionstack/ai";
import {
  compileFeature,
  compileInit,
  compileUiCard,
  compileUiTable,
  runEject,
  runSync,
} from "@orionstack/compiler";
import { EXIT_CODES, OrionError, OrionBlueprintSchema } from "@orionstack/core";
import type { OrionBlueprint } from "@orionstack/core";
import { PRESET_DBS, PRESET_DEPLOYS, searchCapabilities } from "@orionstack/registry";
import type { PresetSelection } from "@orionstack/registry";
import { runOrionCheck } from "@orionstack/security";
import type { CheckExec } from "@orionstack/security";
import type { LanguageModel } from "ai";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * `@orionstack/harness` — headless kernel, terminal UI, and stdio MCP server.
 *
 * The kernel is the event-sourced orchestrator the TUI, the mini fallback,
 * and tests all drive: it routes slash commands and natural-language intent
 * to the deterministic compiler surfaces, honors PLAN/BUILD permissions,
 * and never needs a live model (every AI touch has an offline fallback).
 */

/** Version of the harness package (mirrors the workspace release). */
export const ORION_VERSION = "0.1.0";

/**
 * Final goodbye line — printed by the launcher AFTER the Ink frame unmounts
 * (or after the mini loop ends) so no prompt row can ever render underneath
 * it on Windows PowerShell or any terminal whose erase path is lossy.
 */
export const EXIT_GOODBYE = "Orion session closed. Ship something great.";

/** Package name for provenance traces and mock model providers. */
export const ORION_PACKAGE_NAME = "@orionstack/harness";

/** Interaction permission modes. PLAN never writes; BUILD may. */
export type KernelMode = "PLAN" | "BUILD";

/** Every observable kernel occurrence, in replayable order. */
export type KernelEvent =
  | { readonly type: "user_message"; readonly input: string; readonly at: number }
  | {
      readonly type: "decision_made";
      readonly source: string;
      readonly tier: string;
      readonly detail: string;
      readonly at: number;
    }
  | {
      readonly type: "blueprint_ready";
      readonly blueprint: OrionBlueprint;
      readonly origin: "planner" | "configurator";
      readonly at: number;
    }
  | {
      readonly type: "question_requested";
      readonly id: string;
      readonly question: string;
      readonly choices: readonly string[];
      readonly at: number;
    }
  | {
      readonly type: "approval_requested";
      readonly action: string;
      readonly reason: string;
      readonly at: number;
    }
  | {
      readonly type: "tool_started";
      readonly tool: string;
      readonly detail: string;
      readonly at: number;
    }
  | {
      readonly type: "tool_finished";
      readonly tool: string;
      readonly ok: boolean;
      readonly summary: string;
      readonly at: number;
    }
  | { readonly type: "assistant_message"; readonly text: string; readonly at: number }
  | { readonly type: "mode_changed"; readonly mode: KernelMode; readonly at: number }
  | {
      readonly type: "error";
      readonly message: string;
      readonly code?: string;
      readonly at: number;
    };

/** Event input for {@link HarnessKernel.emit} — `at` stamped at emit time. */
export type EmitInput = KernelEvent extends infer T
  ? T extends { at: number }
    ? Omit<T, "at">
    : never
  : never;

/** One asked question (choices render as an arrow list; text when empty). */
export interface KernelQuestion {
  readonly id: string;
  readonly question: string;
  readonly choices?: readonly string[];
  readonly defaultValue?: string;
}

/** One destructive-action confirmation request. */
export interface KernelApproval {
  readonly action: string;
  readonly reason: string;
}

/** Injectables — everything tests and embedders override. */
export interface KernelDeps {
  /** Absolute project root the kernel operates on. */
  readonly cwd: string;
  /** Explicit decision model (tests inject mocks; production resolves). */
  readonly decisionModel?: Experimental_DecisionModelV4;
  /** System 2 planner model — required for explicit deep planning. */
  readonly plannerModel?: LanguageModel;
  /** Interactive question surface (TUI card / readline / test stub). */
  readonly askQuestion?: (question: KernelQuestion) => Promise<string>;
  /** Interactive approval surface (Y/N card / readline / test stub). */
  readonly askApproval?: (approval: KernelApproval) => Promise<boolean>;
  /** Live event sink (the TUI transcript subscribes here). */
  readonly onEvent?: (event: KernelEvent) => void;
  /** True when an external agent drives the kernel — System 2 stays asleep. */
  readonly isExternalAgent?: boolean;
  /** Env map for model resolution (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Injectable check-runner exec (tests stub this to stay spawn-free). */
  readonly checkExec?: CheckExec;
}

/** Deterministic init preset equivalent to `decodePreset("a")`. */
const DEFAULT_PRESET: PresetSelection = {
  db: "libsql",
  deploy: "vercel",
  font: "geist",
  radius: "md",
  style: "nova",
  theme: "neutral",
};

/** Slash commands surfaced by the TUI palette. */
export const SLASH_COMMANDS: readonly { readonly command: string; readonly hint: string }[] = [
  { command: "/init", hint: "scaffold a new Orion app" },
  { command: "/plan", hint: "switch to PLAN mode (no disk writes)" },
  { command: "/build", hint: "switch to BUILD mode (writes allowed)" },
  { command: "/model", hint: "show the active decision model" },
  { command: "/check", hint: "run the security + quality gate" },
  { command: "/status", hint: "project + kernel status" },
  { command: "/clear", hint: "clear the transcript" },
  { command: "/new", hint: "start a fresh session" },
  { command: "/help", hint: "show every command" },
  { command: "/exit", hint: "leave the harness" },
];

/** Extracts a `named my-saas` / `called my-saas` project slug from a prompt. */
function extractNamedSlug(prompt: string): string | undefined {
  const match = /\b(?:named|called)\s+([a-z][a-z0-9-]{1,48})/i.exec(prompt);
  return match === null ? undefined : match[1]!.toLowerCase();
}

/** One parsed feature field. */
type FeatureField = Extract<OrionBlueprint, { kind: "feature.crud" }>["fields"][number];

/** Parses the CLI feature-field grammar: "title:text,status:enum(open|paid)". */
function parseFieldSpec(spec: string | undefined): FeatureField[] {
  if (spec === undefined || spec.trim() === "") {
    return [{ name: "title", required: true, type: "text" }];
  }
  const fields: FeatureField[] = [];
  for (const raw of spec.split(",")) {
    const entry = raw.trim();
    if (entry === "") {
      continue;
    }
    const [namePart, typePart = "text"] = entry.split(":");
    const name = (namePart ?? "").trim();
    if (name === "") {
      continue;
    }
    const type = typePart.trim().toLowerCase();
    if (type.startsWith("enum(") && type.endsWith(")")) {
      const values = type
        .slice("enum(".length, -1)
        .split("|")
        .map((value) => value.trim())
        .filter((value) => value !== "");
      fields.push({
        enumValues: values.length === 0 ? ["default"] : values,
        name,
        required: false,
        type: "enum",
      });
      continue;
    }
    const normalized = ["text", "integer", "boolean", "timestamp"].includes(type)
      ? (type as "text" | "integer" | "boolean" | "timestamp")
      : "text";
    fields.push({ name, required: false, type: normalized });
  }
  return fields;
}

/** True when the prompt clearly asks for a new application scaffold. */
function looksLikeInitIntent(prompt: string): boolean {
  const lower = prompt.toLowerCase();
  return (
    /\b(create|scaffold|start|new|init)\b[^.]*\b(app|project|application)\b/.test(lower) ||
    /^\/?init\b/.test(lower)
  );
}

/**
 * Headless Orion orchestrator: slash commands, natural-language intent
 * routing, PLAN/BUILD permissions, and event-sourced state. Fully offline
 * by default; AI touches degrade to deterministic heuristics.
 */
export class HarnessKernel {
  private readonly log: KernelEvent[] = [];
  private readonly sinks = new Set<(event: KernelEvent) => void>();
  private mode: KernelMode = "BUILD";
  private readonly deps: KernelDeps;
  private done = false;

  constructor(deps: KernelDeps) {
    this.deps = deps;
  }

  /** Replayable event log (cleared by `/clear` and `/new`). */
  get events(): readonly KernelEvent[] {
    return [...this.log];
  }

  /** Current permission mode. */
  getMode(): KernelMode {
    return this.mode;
  }

  /** True once `/exit` ran (the TUI/mini loop observes this). */
  isDone(): boolean {
    return this.done;
  }

  /** Switches PLAN/BUILD and records the transition. */
  setMode(mode: KernelMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    this.emit({ type: "mode_changed", mode });
    this.say(
      `Mode: ${mode}${mode === "PLAN" ? " — disk writes are blocked; flows print proposed commands." : " — compiler flows may write."}`,
    );
  }

  /** Drops the transcript (mode and session identity persist). */
  clearTranscript(): void {
    this.log.length = 0;
  }

  /** Subscribes a live event sink; returns an unsubscribe function. */
  subscribe(sink: (event: KernelEvent) => void): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  /** Removes a previously subscribed event sink. */
  unsubscribe(sink: (event: KernelEvent) => void): void {
    this.sinks.delete(sink);
  }

  /** Main entry: routes one user line (slash or natural language). */
  async submit(input: string): Promise<void> {
    const trimmed = input.trim();
    this.emit({ type: "user_message", input: trimmed });
    if (trimmed === "") {
      return;
    }
    try {
      if (trimmed.startsWith("/")) {
        await this.handleSlash(trimmed);
        return;
      }
      await this.handleNaturalLanguage(trimmed);
    } catch (error) {
      const code = error instanceof OrionError ? error.code : undefined;
      const message = error instanceof Error ? error.message : String(error);
      this.emit({ type: "error", message, ...(code === undefined ? {} : { code }) });
      this.say(`Failed: ${message}`);
    }
  }

  /** Explicit System 2 invocation — never auto-triggered, never for agents. */
  async deepPlan(prompt: string): Promise<void> {
    if (this.deps.isExternalAgent === true) {
      this.say(
        "System 2 planning is disabled for external agent sessions; use /init, /check, or the `orion mcp` tools instead.",
      );
      return;
    }
    if (this.deps.plannerModel === undefined) {
      this.say(
        "No planner model configured — deep planning needs a configured provider. Deterministic flows (/init, feature, card, table) still work offline.",
      );
      return;
    }
    const result = await planBlueprint({ model: this.deps.plannerModel, prompt });
    this.emit({ type: "blueprint_ready", blueprint: result.blueprint, origin: "planner" });
    this.say(
      `Blueprint ready (${result.blueprint.kind} "${result.blueprint.name}", ${result.toolCalls} tool call(s), ${result.steps} step(s)). Switch to /build and ask me to apply it.`,
    );
  }

  private emit(event: EmitInput): void {
    const stamped = { ...event, at: Date.now() } as KernelEvent;
    this.log.push(stamped);
    this.deps.onEvent?.(stamped);
    for (const sink of this.sinks) {
      sink(stamped);
    }
  }

  private say(text: string): void {
    this.emit({ type: "assistant_message", text });
  }

  private async resolveModel(): Promise<DecisionModelResolution> {
    return resolveDecisionModel({
      ...(this.deps.decisionModel === undefined ? {} : { explicitModel: this.deps.decisionModel }),
      ...(this.deps.env === undefined ? {} : { env: this.deps.env }),
    });
  }

  private async handleSlash(input: string): Promise<void> {
    const spaceIndex = input.indexOf(" ");
    const command = (spaceIndex === -1 ? input : input.slice(0, spaceIndex)).toLowerCase();
    const rest = spaceIndex === -1 ? "" : input.slice(spaceIndex + 1).trim();
    switch (command) {
      case "/help":
        this.say(SLASH_COMMANDS.map((entry) => `${entry.command} — ${entry.hint}`).join("\n"));
        return;
      case "/plan":
        this.setMode("PLAN");
        return;
      case "/build":
        this.setMode("BUILD");
        return;
      case "/exit":
        // The goodbye is intentionally NOT a transcript entry: the launchers
        // print it after unmount (EXIT_GOODBYE) so the exit banner is the
        // last thing on screen — never a trailing `[BUILD] ❯ █` frame.
        this.done = true;
        return;
      case "/clear":
        this.clearTranscript();
        this.say("Transcript cleared.");
        return;
      case "/new":
        this.clearTranscript();
        this.mode = "BUILD";
        this.emit({ type: "mode_changed", mode: "BUILD" });
        this.say("New session started (mode reset to BUILD).");
        return;
      case "/status":
        this.reportStatus();
        return;
      case "/model":
        await this.reportModel();
        return;
      case "/check":
        await this.runCheckFlow();
        return;
      case "/init":
        await this.initFlow(rest);
        return;
      default:
        this.say(`Unknown command "${command}". Try /help for the full list.`);
    }
  }

  private async handleNaturalLanguage(input: string): Promise<void> {
    const lower = input.toLowerCase();

    if (/^\s*(plan|blueprint)\b/.test(lower)) {
      await this.deepPlan(input);
      return;
    }
    if (looksLikeInitIntent(input)) {
      await this.initFlow(input);
      return;
    }
    const featureMatch =
      /(?:add|create|generate|new)\s+(?:an?\s+)?feature\s+([a-z][a-z0-9-]*)/i.exec(input);
    if (featureMatch !== null) {
      const fieldsMatch = /\bfields?\s+([\w:,()|-\s]+)$/i.exec(input);
      await this.featureFlow(featureMatch[1]!.toLowerCase(), fieldsMatch?.[1]);
      return;
    }
    const uiMatch = /(?:add|create|generate|new)\s+(card|table)\s+([a-z][a-z0-9-]*)/i.exec(input);
    if (uiMatch !== null) {
      await this.uiFlow(
        uiMatch[1]!.toLowerCase() as "card" | "table",
        uiMatch[2]!.toLowerCase(),
        input,
      );
      return;
    }
    if (/\beject\b/.test(lower)) {
      await this.ejectFlow();
      return;
    }
    if (/\b(sync|refresh)\b/.test(lower)) {
      await this.syncFlow();
      return;
    }
    if (/\b(check|checks|lint|typecheck|audit)\b/.test(lower)) {
      await this.runCheckFlow();
      return;
    }
    await this.suggest(input);
  }

  /** Offline capability suggestions for unrecognized prompts. */
  private async suggest(input: string): Promise<void> {
    const hits = searchCapabilities(input, 3);
    if (hits.length === 0) {
      this.say(
        'I couldn\'t map that to an Orion flow. Try /help, or ask: "create a postgres app named my-saas", "add feature invoices", "add card spotlight", "check".',
      );
      return;
    }
    this.say(
      `I couldn't map that directly. Closest Orion capabilities:\n${hits
        .map((hit) => `  ${hit.command} — ${hit.description}`)
        .join("\n")}\nTry the matching slash command from /help.`,
    );
  }

  private reportStatus(): void {
    const manifestPresent = existsSync(join(this.deps.cwd, "orion.json"));
    const configPresent = existsSync(join(this.deps.cwd, "orion.config.ts"));
    const featuresDir = join(this.deps.cwd, "src", "features");
    const features = existsSync(featuresDir)
      ? readdirSync(featuresDir).filter((entry) => !entry.startsWith("."))
      : [];
    const lockPresent = existsSync(join(this.deps.cwd, ".orion", "mcp-lock.json"));
    this.say(
      [
        `cwd: ${this.deps.cwd}`,
        `mode: ${this.mode}`,
        `manifest: ${manifestPresent ? "orion.json present" : "no orion.json (run /init)"}`,
        `config: ${configPresent ? "orion.config.ts present" : "no orion.config.ts"}`,
        `features: ${features.length === 0 ? "none" : features.join(", ")}`,
        `mcp-lock: ${lockPresent ? "present" : "absent"}`,
      ].join("\n"),
    );
  }

  private async reportModel(): Promise<void> {
    const resolution = await this.resolveModel();
    this.emit({
      type: "decision_made",
      source: resolution.source,
      tier: resolution.tier,
      detail: resolution.model?.modelId ?? "offline heuristic",
    });
    this.say(
      resolution.model === undefined
        ? "No model configured — running in deterministic offline-heuristic mode (nothing breaks without API keys)."
        : `Decision model: ${resolution.model.modelId} — source ${resolution.source} (tier ${resolution.tier}).`,
    );
  }

  /** PLAN-mode guard: prints the proposed command instead of writing. */
  private planOnly(tool: string, command: string): void {
    this.emit({ type: "tool_started", tool, detail: "PLAN mode — execution blocked" });
    this.say(
      `PLAN mode: nothing was written. Proposed command:\n\n  ${command}\n\nSwitch to /build to execute.`,
    );
    this.emit({ type: "tool_finished", tool, ok: true, summary: "planned (PLAN mode)" });
  }

  private async initFlow(prompt: string): Promise<void> {
    const resolution = await this.resolveModel();
    const pruned =
      resolution.model === undefined
        ? pruneInitQuestionsOffline(prompt)
        : await pruneInitQuestions({ prompt, resolution });

    const named = extractNamedSlug(prompt) ?? pruned.suggestedName;
    let projectName = named ?? "orion-app";
    projectName = await this.ask({
      id: "init.name",
      question: "Project name (lowercase slug)?",
      defaultValue: projectName,
    });
    let db = pruned.db;
    if (db === undefined) {
      db = (await this.ask({
        id: "init.db",
        question: "Database engine?",
        choices: [...PRESET_DBS],
        defaultValue: "libsql",
      })) as "libsql" | "postgres";
    }
    let deploy = pruned.deploy;
    if (deploy === undefined) {
      deploy = (await this.ask({
        id: "init.deploy",
        question: "Deploy target?",
        choices: [...PRESET_DEPLOYS],
        defaultValue: "vercel",
      })) as "vercel" | "docker";
    }

    const preset: PresetSelection = { ...DEFAULT_PRESET, db, deploy };
    const projectRoot = join(this.deps.cwd, projectName);
    const command = `orion init ${projectName} --db ${db} --deploy ${deploy}`;

    if (this.mode === "PLAN") {
      this.planOnly("compileInit", command);
      return;
    }

    // Disk-writing flows ALWAYS gate behind the approval card (Task 08 D2.2):
    // the card shows the exact target path and command before any file is
    // written. Headless drivers (no askApproval wired — tests, MCP) keep the
    // non-interactive auto-approve default.
    const approved = await this.requestApproval({
      action: "compileInit",
      reason: `writes a new app "${projectName}/" into ${this.deps.cwd} — ${command}`,
    });
    if (!approved) {
      this.emit({
        type: "tool_finished",
        tool: "compileInit",
        ok: true,
        summary: "declined by operator",
      });
      this.say("Understood — nothing was written.");
      return;
    }

    this.emit({ type: "tool_started", tool: "compileInit", detail: command });
    const result = await compileInit({ projectRoot, projectName, preset });
    this.emit({
      type: "decision_made",
      source: resolution.source,
      tier: resolution.tier,
      detail: `init ${projectName} (db ${db}, deploy ${deploy})`,
    });
    this.emit({
      type: "tool_finished",
      tool: "compileInit",
      ok: true,
      summary: `${result.flush.written.length} file(s) → ${projectName}/`,
    });
    this.say(
      `Scaffolded ${projectName}/ with ${result.flush.written.length} files (db ${db}, deploy ${deploy}). Next: pnpm install && pnpm dev inside it.${
        result.parentWorkspace === undefined
          ? ""
          : `\nNote: parent pnpm workspace detected at ${result.parentWorkspace} — an isolated pnpm-workspace.yaml was written so installs stay local to the app.`
      }`,
    );
  }

  private async featureFlow(slug: string, fieldSpec: string | undefined): Promise<void> {
    const blueprint = OrionBlueprintSchema.parse({
      fields: parseFieldSpec(fieldSpec),
      kind: "feature.crud",
      name: slug,
      roles: ["user"],
      tenantScoped: false,
      withForm: true,
      withMcp: true,
      withTable: true,
    });
    this.emit({ type: "blueprint_ready", blueprint, origin: "configurator" });
    await this.compileBlueprint(blueprint, `orion g feature ${slug}`, "compileFeature");
  }

  private async uiFlow(surface: "card" | "table", slug: string, prompt: string): Promise<void> {
    const resolution = await this.resolveModel();
    const configured = await configureUiComponent({ name: slug, prompt, resolution, surface });
    this.emit({
      type: "decision_made",
      source: resolution.source,
      tier: resolution.tier,
      detail: `${surface} ${slug} → archetype ${configured.archetype} (${configured.mode}, ${configured.overridesApplied} override(s))`,
    });
    this.emit({ type: "blueprint_ready", blueprint: configured.blueprint, origin: "configurator" });
    await this.compileBlueprint(
      configured.blueprint,
      `orion ui ${surface} ${slug}`,
      surface === "card" ? "compileUiCard" : "compileUiTable",
    );
  }

  private async compileBlueprint(
    blueprint: OrionBlueprint,
    command: string,
    tool: string,
  ): Promise<void> {
    if (this.mode === "PLAN") {
      this.planOnly(tool, command);
      return;
    }
    const approved = await this.requestApproval({
      action: tool,
      reason: `writes ${blueprint.kind} "${blueprint.name}" into ${this.deps.cwd}`,
    });
    if (!approved) {
      this.emit({ type: "tool_finished", tool, ok: true, summary: "declined by operator" });
      this.say("Understood — nothing was written.");
      return;
    }
    this.emit({ type: "tool_started", tool, detail: command });
    // The approval card above is the explicit overwrite consent — the
    // compiler guardrails still refuse anything the operator never saw.
    const options = { projectRoot: this.deps.cwd, isTTY: false, overwrite: true };
    const result =
      blueprint.kind === "feature.crud"
        ? await compileFeature({ blueprint, ...options })
        : blueprint.kind === "ui.table"
          ? await compileUiTable({ blueprint, ...options })
          : await compileUiCard({ blueprint, ...options });
    const files = "files" in result ? result.files : [];
    this.emit({
      type: "tool_finished",
      tool,
      ok: true,
      summary: `${files.length} file(s) written`,
    });
    this.say(
      `Generated ${blueprint.kind} "${blueprint.name}" — ${files.length} file(s). Registries + lockfile refreshed.`,
    );
  }

  private async runCheckFlow(): Promise<void> {
    this.emit({ type: "tool_started", tool: "runOrionCheck", detail: this.deps.cwd });
    const report = await runOrionCheck({
      projectRoot: this.deps.cwd,
      skipTests: true,
      ...(this.deps.checkExec === undefined ? {} : { exec: this.deps.checkExec }),
    });
    const failed = report.stages.filter((stage) => stage.status === "fail");
    const findings = report.stages.reduce(
      (count, stage) => count + (stage.findings?.length ?? 0),
      0,
    );
    this.emit({
      type: "tool_finished",
      tool: "runOrionCheck",
      ok: report.ok,
      summary: report.ok
        ? `${report.stages.length} stage(s) passed`
        : `${failed.length} failed stage(s), ${findings} finding(s)`,
    });
    this.say(
      report.ok
        ? `Check passed — ${report.stages.length} stage(s) clean.`
        : `Check failed (exit ${report.exitCode}):\n${failed
            .map(
              (stage) =>
                `  ${stage.id}: ${(stage.findings ?? []).map((finding) => finding.ruleId).join(", ") || stage.summary}`,
            )
            .join("\n")}`,
    );
  }

  private async syncFlow(): Promise<void> {
    const command = "orion sync";
    if (this.mode === "PLAN") {
      this.planOnly("runSync", command);
      return;
    }
    this.emit({ type: "tool_started", tool: "runSync", detail: command });
    const result = await runSync({
      projectRoot: this.deps.cwd,
      isTTY: false,
      machineOwnedUpdate: true,
    });
    this.emit({
      type: "tool_finished",
      tool: "runSync",
      ok: true,
      summary: `${result.tools.length} tool(s) repinned`,
    });
    this.say(
      `Sync complete — features: ${result.features.length === 0 ? "none" : result.features.join(", ")}, tools repinned: ${result.tools.length === 0 ? "0" : result.tools.length}.${result.unsafeChanges.length > 0 ? `\nUnsafe schema changes:\n${result.unsafeChanges.map((change) => `  ${change.kind}: ${change.detail}`).join("\n")}` : ""}`,
    );
  }

  private async ejectFlow(): Promise<void> {
    if (this.mode === "PLAN") {
      this.planOnly("runEject", "orion eject --yes");
      return;
    }
    const approved = await this.requestApproval({
      action: "runEject",
      reason: "inlines Orion runtime helpers into src/lib/orion and rewrites imports",
    });
    if (!approved) {
      this.emit({
        type: "tool_finished",
        tool: "runEject",
        ok: true,
        summary: "declined by operator",
      });
      this.say("Eject cancelled — project unchanged.");
      return;
    }
    this.emit({ type: "tool_started", tool: "runEject", detail: "orion eject --yes" });
    const result = await runEject({ projectRoot: this.deps.cwd, isTTY: false, overwrite: true });
    this.emit({
      type: "tool_finished",
      tool: "runEject",
      ok: true,
      summary: `${result.flush.written.length} file(s) inlined, ${result.rewrittenImports} import(s) rewritten`,
    });
    this.say(
      `Ejected — ${result.flush.written.length} helper file(s) inlined, ${result.rewrittenImports} import(s) rewritten to @/lib/orion.`,
    );
  }

  private async ask(question: KernelQuestion): Promise<string> {
    const choices = question.choices ?? [];
    this.emit({
      type: "question_requested",
      id: question.id,
      question: question.question,
      choices,
    });
    if (this.deps.askQuestion === undefined) {
      return question.defaultValue ?? choices[0] ?? "";
    }
    return this.deps.askQuestion(question);
  }

  private async requestApproval(approval: KernelApproval): Promise<boolean> {
    this.emit({ type: "approval_requested", action: approval.action, reason: approval.reason });
    if (this.deps.askApproval === undefined) {
      return true;
    }
    return this.deps.askApproval(approval);
  }
}

/** Convenience: exit code Orion uses for successful interactive sessions. */
export const KERNEL_EXIT_OK = EXIT_CODES.OK;
