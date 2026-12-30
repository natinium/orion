export { runOrionCheck, ORION_LINT_ARGS } from "./check-runner";
export type { CheckCommand, CheckExec, OrionCheckOptions } from "./check-runner";
export { auditDependencies } from "./dep-audit";
export { verifyMcpLockIntegrity } from "./mcp-integrity";
export type { McpIntegrityResult } from "./mcp-integrity";
export {
  featureIdOf,
  isUnder,
  readProjectFileText,
  scanProject,
  toPosixRel,
} from "./static/ast-scanner";
export type { ProjectScan, ScannedFile } from "./static/ast-scanner";
export { runStaticSecurityRules, STATIC_RULES } from "./static/rules";
export {
  SECURITY_EXIT_CODE,
  TOOLCHAIN_EXIT_CODE,
  type CheckStageResult,
  type OrionCheckReport,
  type SecurityFinding,
  type SecuritySeverity,
} from "./types";
