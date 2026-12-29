/**
 * Orchestrator barrel (Task 11B STEP 3) — the race-free multi-worker
 * orchestration surface: blackboard, resource locks, worker registry, and
 * the 4-stage DAG runner.
 */

export { OrionBlackboard } from "./blackboard";
export {
  orderProposalsForCommit,
  partitionProposalWrites,
  sharedResources,
  withResourceLocks,
} from "./resource-lock";
export { BUILTIN_WORKER_SPECS, WorkerRegistry } from "./worker-registry";
export {
  CORE_WORKER_SPECS,
  executeRecipeProposals,
  runEnvPreflight,
  runParallelVerification,
  readProjectManifestInfo,
  pathIsDirectory,
  type VerifyCheckResult,
} from "./workers/core";
export { SPECIALIST_WORKER_SPECS } from "./workers/specialists";
export {
  runOrchestratedBuild,
  type OrchestratedBuildResult,
  type OrchestratorHooks,
  type OrchestratorOptions,
} from "./dag-runner";
