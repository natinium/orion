/**
 * @orionstack/harness — headless kernel and dev-server supervision for
 * external coding harnesses.
 *
 * The Ink TUI is gone and the stdio MCP server is retired (v3 CLI-first
 * pivot): harnesses like Claude Code, Codex, and OpenCode drive Orion
 * directly through `orion --json` shell commands, while the slim kernel
 * keeps the deterministic command routing + event stream for embedded
 * front-ends and tests, and the supervisor keeps `orion dev` cleanly
 * owned.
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

// Dev-server supervision (orion dev / build --watch)
export {
  startDevServer,
  probeHealthUrl,
  DEFAULT_DEV_PORT,
  DEV_BOOT_TIMEOUT_MS,
  type DevServerHealth,
  type DevServerOptions,
  type DevServerSupervisor,
} from "./dev-server";
