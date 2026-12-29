/**
 * @orionstack/exec — cross-OS process execution for Orion.
 *
 * Project-bin resolution via `createRequire`, `.cmd`-safe tool spawning with
 * zero Node 24 `DEP0190` warnings, package-manager detection, and package
 * manager installs. Used by the compiler (oxfmt), security (`orion check`),
 * CLI (doctor/build gates), and harness (dev server) so every external
 * process follows ONE audited spawn policy (Task 10D STEP 2).
 */

export {
  detectPackageManager,
  isRunnerUnavailable,
  resolveProjectBinJs,
  runPackageManager,
  runPackageManagerAsync,
  runPathTool,
  runPathToolAsync,
  resolvePackageRoot,
  runProjectTool,
  runProjectToolAsync,
  type PackageManager,
  type RunToolOptions,
  type ToolRunResult,
} from "./spawn";
