/**
 * @orionstack/harness — headless kernel and stdio MCP server for external
 * coding harnesses.
 *
 * The Ink TUI is gone (v3 pivot): harnesses like Claude Code, Codex, and
 * OpenCode drive Orion through the CLI and MCP surfaces, while the slim
 * kernel keeps the deterministic command routing + event stream for
 * embedded front-ends and tests.
 */

// Package identity
export { EXIT_GOODBYE, ORION_PACKAGE_NAME, ORION_VERSION } from "./kernel";

// Headless kernel
export {
  HarnessKernel,
  KERNEL_EXIT_OK,
  SLASH_COMMANDS,
  type KernelDeps,
  type KernelEvent,
  type KernelMode,
} from "./kernel";

// MCP server (`orion mcp`)
export {
  createOrionMcpServer,
  MCP_TOOL_IDS,
  startOrionMcpStdio,
  type OrionMcpServerOptions,
} from "./mcp-server";
