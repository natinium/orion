/**
 * @orionstack/harness — headless kernel, terminal UI, and stdio MCP server.
 *
 * One kernel, three front-ends: the Ink TUI (raw-mode terminals), the mini
 * readline fallback (no raw mode / `--mini`), and the stdio MCP server for
 * external agents. Everything is deterministic and offline by default.
 */

// Package identity
export { EXIT_GOODBYE, ORION_PACKAGE_NAME, ORION_VERSION } from "./kernel";

// Headless kernel
export {
  HarnessKernel,
  KERNEL_EXIT_OK,
  SLASH_COMMANDS,
  type KernelApproval,
  type KernelDeps,
  type KernelEvent,
  type KernelMode,
  type KernelQuestion,
} from "./kernel";

// MCP server (`orion mcp`)
export { createOrionMcpServer, startOrionMcpStdio, type OrionMcpServerOptions } from "./mcp-server";

// Ink TUI
export {
  eventToEntry,
  launchTui,
  OrionApp,
  type TranscriptEntry,
  type TuiLaunchOptions,
} from "./tui/App";
export { ApprovalCard, QuestionCard } from "./tui/InteractiveCards";
export { clampPaletteIndex, filterSlashCommands, SlashPalette } from "./tui/SlashPalette";
export {
  formatMiniEvent,
  launchMini,
  MINI_BANNER,
  runMiniLoop,
  runMiniSession,
  supportsRawMode,
  type MiniIo,
} from "./tui/MiniFallback";
