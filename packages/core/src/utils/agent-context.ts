/**
 * Agent context detection — the single pure source Orion uses to decide how
 * to talk to the process driving it.
 *
 * The function is deliberately 100% web-standard: it takes the environment
 * map and a TTY probe as arguments instead of touching `process`, so the
 * kernel keeps its zero-Node-imports guarantee and stays unit-testable from
 * any runtime (browser, worker, edge, CLI).
 *
 * Detection order matters and is append-only: the first matching harness
 * wins, and new harnesses MUST be appended to the end of
 * {@link AGENT_ENV_VARS} so existing agent ids never shift meaning.
 */

/** Structured result of {@link detectAgentContext}. */
export interface AgentContextInfo {
  /** True when an external coding harness (or the generic marker) is detected. */
  readonly isExternalAgent: boolean;
  /** Stable agent id (`claude-code`, `cursor`, ...), or `null` when human/CI. */
  readonly agentId: string | null;
  /** True when running under a CI system (`CI=true` / `CI=1`). */
  readonly isCI: boolean;
  /** True only for a real interactive human terminal: TTY && !agent && !CI. */
  readonly isInteractive: boolean;
}

/** One harness row: stable id plus the env variables that trigger it. */
export interface AgentHarnessEntry {
  readonly id: string;
  readonly vars: readonly string[];
}

/**
 * Ordered harness table (append-only). Each entry maps one or more
 * environment variable names to a stable agent id; a variable "matches"
 * when it is present and non-empty after trimming.
 */
export const AGENT_ENV_VARS: readonly AgentHarnessEntry[] = [
  { id: "claude-code", vars: ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] },
  { id: "codex", vars: ["CODEX_CLI", "CODEX_SANDBOX"] },
  { id: "opencode", vars: ["OPENCODE"] },
  { id: "cursor", vars: ["CURSOR_TRACE_ID", "CURSOR_AGENT"] },
  { id: "gemini-cli", vars: ["GEMINI_CLI"] },
  { id: "antigravity", vars: ["ANTIGRAVITY_AGENT"] },
  { id: "amp", vars: ["AMP_CLI"] },
  { id: "warp", vars: ["WARP_AI"] },
  { id: "crush", vars: ["CRUSH_AGENT"] },
  { id: "goose", vars: ["GOOSE_AGENT"] },
  { id: "cline", vars: ["CLINE_TASK_ID"] },
  { id: "qwen-code", vars: ["QWEN_CODE"] },
  { id: "pi", vars: ["PI_AGENT"] },
  { id: "deepseek", vars: ["DEEPSEEK_HARNESS"] },
  { id: "copilot-cli", vars: ["GITHUB_COPILOT_CLI"] },
  { id: "kiro", vars: ["KIRO_AGENT"] },
  { id: "junie", vars: ["JUNIE_AGENT"] },
  { id: "auggie", vars: ["AUGGIE_AGENT"] },
  { id: "vscode-copilot", vars: ["VSCODE_COPILOT_CHAT"] },
  { id: "generic-ai-agent", vars: ["AI_AGENT"] },
];

/**
 * Text prepended to `--help` output whenever an external agent is detected.
 * It steers harnesses to the offline discovery commands BEFORE guessing
 * flags — capability search first, exact input schema second.
 */
export const AGENT_DISCOVERY_HELP = [
  "── ORION AGENT DISCOVERY PROTOCOL ───────────────────────────────────────",
  "An external coding agent is driving this CLI. Before invoking anything:",
  '  1. `orion cli search "<task>" --json`   ranked capability search (offline)',
  "  2. `orion schema <capability-id> --json` exact JSON Schema input contract",
  "Never guess flags: the schema output is the authoritative argument contract.",
  "With `--json`, stdout ALWAYS carries one parseable envelope",
  '(`{"ok":true,...}` or `{"ok":false,"error":{...}}`); human logs go to stderr.',
  "Exit codes: 0 ok · 1 runtime · 2 validation/missing flags · 3 aborted · 4 security.",
  "──────────────────────────────────────────────────────────────────────────",
].join("\n");

/** Returns true when the env variable is present and non-empty. */
function hasValue(env: Record<string, string | undefined>, name: string): boolean {
  const value = env[name];
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Detects the driving context from the environment and a TTY probe.
 * Pure: no `process`, no Node builtins, fully deterministic.
 *
 * @param env - Environment map (e.g. `process.env`).
 * @param isTTY - Whether the primary output stream is a terminal.
 */
export function detectAgentContext(
  env: Record<string, string | undefined>,
  isTTY: boolean,
): AgentContextInfo {
  let agentId: string | null = null;
  for (const harness of AGENT_ENV_VARS) {
    if (harness.vars.some((name) => hasValue(env, name))) {
      agentId = harness.id;
      break;
    }
  }
  const isCI = env.CI === "true" || env.CI === "1";
  return {
    agentId,
    isCI,
    isExternalAgent: agentId !== null,
    isInteractive: isTTY && agentId === null && !isCI,
  };
}
