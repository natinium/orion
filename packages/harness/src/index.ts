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
export * from "./intents";
export * from "./packs";
export { EXIT_GOODBYE, ORION_PACKAGE_NAME, ORION_VERSION } from "./kernel";

// Task 11B — race-free multi-worker orchestrator over the shared blackboard.
export {
  BUILTIN_WORKER_SPECS,
  CORE_WORKER_SPECS,
  OrionBlackboard,
  SPECIALIST_WORKER_SPECS,
  WorkerRegistry,
  executeRecipeProposals,
  orderProposalsForCommit,
  partitionProposalWrites,
  runEnvPreflight,
  runOrchestratedBuild,
  runParallelVerification,
  sharedResources,
  withResourceLocks,
  type OrchestratedBuildResult,
  type OrchestratorHooks,
  type OrchestratorOptions,
  type VerifyCheckResult,
} from "./orchestrator";

// Headless kernel
export {
  HarnessKernel,
  KERNEL_EXIT_OK,
  SLASH_COMMANDS,
  type KernelDeps,
  type KernelEvent,
  type KernelMode,
} from "./kernel";

// Dev-server supervision (orion dev / build --watch) + detached lifecycle
// (orion dev start --open / stop / status — Task 10E STEP 5) + Task 10H
// STEP 1 dual-stack incremental port selection, strict child-liveness,
// verified page load and the step-by-step launch trace.
export {
  startDevServer,
  probeHealthUrl,
  startDetachedDevServer,
  stopDetachedDevServer,
  devServerStatus,
  openInBrowser,
  buildWin32DevBootstrapScript,
  buildWin32WmiEncodedCommand,
  readDevPid,
  readDevPort,
  readDevServerEndpoint,
  isPidAlive,
  isDevServerPidAlive,
  findAvailablePort,
  failedTraceStep,
  DEFAULT_DEV_PORT,
  DEV_BOOT_TIMEOUT_MS,
  DEV_PID_FILE,
  DEV_LOG_FILE,
  type BrowserOpenResult,
  type DetachedDevServerDeps,
  type Win32DevBootstrapArgs,
  type DetachedDevServerStart,
  type DetachedDevServerStatus,
  type DetachedDevServerStop,
  type DevServerEndpoint,
  type DevServerHealth,
  type DevServerOptions,
  type DevServerSupervisor,
  type DevStartStep,
  type FindAvailablePortDeps,
  type PortScanResult,
} from "./dev-server";
