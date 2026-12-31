import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * Cross-OS project-tool execution (Task 10D STEP 2).
 *
 * Windows dogfooding uncovered two failure classes Orion used to hit:
 *
 * 1. `.cmd` shim resolution — `spawnSync("oxlint", …)` cannot find the npm
 *    `.cmd` shim on `win32`, so `orion check` / `orion doctor` silently
 *    degraded. The fix: resolve the real JS bin entry
 *    (`node_modules/<pkg>/package.json` → `bin`) via `createRequire` and run
 *    it with `process.execPath` — pure Node, `shell: false`, works on every
 *    OS Node supports.
 * 2. Node 24 `[DEP0190]` warnings — passing an args ARRAY together with
 *    `shell: true` is deprecated. Orion never combines the two: either
 *    `shell: false` with an argv array, or `cmd.exe /d /s /c` with a single
 *    command string built ONLY from Orion-controlled enum/literal arguments
 *    (never user input).
 *
 * Every helper returns a plain `{ status, stdout, stderr }` result — callers
 * own the OrionError policy (fail fast, warn, or degrade).
 */

/** Uniform result shape for every spawned tool. */
export interface ToolRunResult {
  /** Process exit status (127 = runner/tool not found). */
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Options for tool/package-manager runs. */
export interface RunToolOptions {
  /** Kill the child after this many ms (default: none). */
  readonly timeoutMs?: number;
  /** Working directory override (runPathToolAsync). */
  readonly cwd?: string;
  /** Max stdout/stderr bytes captured (default 64 MiB). */
  readonly maxBufferBytes?: number;
  /** Platform override (tests). Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Working directory override (defaults to the caller's cwd). */
  readonly cwd?: string;
}

/** Supported package managers Orion can drive. */
export type PackageManager = "bun" | "npm" | "pnpm" | "yarn";

const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Shared spawnSync options (mutable `stdio` tuple — Node's SpawnSyncOptions
 * rejects readonly arrays).
 */
function baseSpawnOptions(options: RunToolOptions, cwd?: string) {
  return {
    encoding: "utf8" as const,
    stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    maxBuffer: options.maxBufferBytes ?? DEFAULT_MAX_BUFFER,
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
    ...(cwd === undefined ? {} : { cwd }),
  };
}

/**
 * Resolves the JS entry file of a package's `bin` as installed under
 * `projectRoot` — via `createRequire`, exactly like Node module resolution
 * (pnpm/npm/yarn layouts all work). Returns `undefined` when the package is
 * not installed there.
 */
export function resolveProjectBinJs(
  projectRoot: string,
  pkg: string,
  binName?: string,
): string | undefined {
  let pkgJsonPath: string;
  try {
    const req = createRequire(join(projectRoot, "package.json"));
    pkgJsonPath = req.resolve(`${pkg}/package.json`);
  } catch {
    return undefined;
  }
  let manifest: { bin?: string | Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as typeof manifest;
  } catch {
    return undefined;
  }
  const binField = manifest.bin;
  let relBin: string | undefined;
  if (typeof binField === "string") {
    relBin = binField;
  } else if (binField !== undefined && binField !== null) {
    const entries = Object.entries(binField);
    if (entries.length === 0) {
      return undefined;
    }
    const wanted = binName ?? pkg.split("/").at(-1) ?? "";
    relBin =
      entries.find(([key]) => key === wanted)?.[1] ??
      entries.find(([key]) => key === pkg)?.[1] ??
      entries[0]?.[1];
  }
  if (relBin === undefined || relBin === "") {
    return undefined;
  }
  const absolute = join(pkgJsonPath, "..", relBin);
  return existsSync(absolute) ? absolute : undefined;
}

/**
 * True when a failed tool run means "runner unreachable" — not a lint/type/
 * test violation. Shared by `orion check`, the build gates, and doctor.
 */
export function isRunnerUnavailable(status: number, output: string): boolean {
  return (
    status === 127 ||
    output.includes("ERR_PNPM_RECURSIVE_EXEC_NO_PACKAGE") ||
    output.includes("ERR_PNPM_NO_MATCHING_VERSION") ||
    // pnpm exec: requested binary not installed in this workspace.
    /Command "\w+" not found/.test(output) ||
    /command not found/i.test(output) ||
    /is not recognized as an internal or external command/i.test(output)
  );
}

/**
 * Runs a project-local npm tool (oxlint, oxfmt, tsc, vitest, next, …):
 * 1. JS bin via `createRequire` + `process.execPath` (`shell: false`) — the
 *    canonical path on every OS.
 * 2. `node_modules/.bin` shim fallback — POSIX shebang scripts spawn
 *    directly; on `win32` the `.cmd` shim runs through
 *    `cmd.exe /d /s /c <command string>` (`shell: false`, zero DEP0190).
 */
export function runProjectTool(
  projectRoot: string,
  pkg: string,
  binName: string,
  args: readonly string[],
  options: RunToolOptions = {},
): ToolRunResult {
  const spawnOptions = baseSpawnOptions(options, projectRoot);
  const platform = options.platform ?? process.platform;

  const binJs = resolveProjectBinJs(projectRoot, pkg, binName);
  if (binJs !== undefined) {
    const result = spawnSync(process.execPath, [binJs, ...args], {
      ...spawnOptions,
      shell: false,
    });
    if (result.error === undefined) {
      return {
        status: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    }
  }

  // Fallback: the `.bin` shim (POSIX shebang / Windows .cmd via cmd.exe).
  const binDir = join(projectRoot, "node_modules", ".bin");
  const posixShim = join(binDir, binName);
  if (platform !== "win32" && existsSync(posixShim)) {
    const result = spawnSync(posixShim, [...args], { ...spawnOptions, shell: false });
    return {
      status: result.status ?? 129,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
  if (platform === "win32" && existsSync(`${posixShim}.cmd`)) {
    const command = `${binName} ${args.join(" ")}`.trim();
    const result = spawnSync("cmd.exe", ["/d", "/s", "/c", command], {
      ...spawnOptions,
      shell: false,
    });
    return {
      status: result.status ?? 129,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }

  return {
    status: 127,
    stdout: "",
    stderr: `tool "${binName}" (from ${pkg}) not found under ${projectRoot}`,
  };
}

/** Lockfile file names that identify a package manager, checked in order. */
const PM_LOCKFILES: readonly (readonly [PackageManager, readonly string[]])[] = [
  ["pnpm", ["pnpm-lock.yaml"]],
  ["yarn", ["yarn.lock"]],
  ["bun", ["bun.lockb", "bun.lock"]],
  ["npm", ["package-lock.json", "npm-shrinkwrap.json"]],
];

/**
 * Detects the package manager that owns `projectRoot` (lockfile evidence).
 * Returns `undefined` with no lockfile — callers fall back to their own
 * recorded decision (never a silent guess).
 */
export function detectPackageManager(projectRoot: string): PackageManager | undefined {
  for (const [pm, lockfiles] of PM_LOCKFILES) {
    for (const lockfile of lockfiles) {
      if (existsSync(join(projectRoot, lockfile))) {
        return pm;
      }
    }
  }
  return undefined;
}

/**
 * Runs a package-manager command (`install`, `exec`, …) in `projectRoot`.
 * POSIX spawns the PM binary directly (`shell: false`); Windows routes one
 * command STRING through `cmd.exe /d /s /c` (`shell: false`, zero DEP0190).
 * `pm` must come from {@link detectPackageManager} or Orion's recorded
 * scaffold decision — a closed enum, never raw user input.
 */
export function runPackageManager(
  projectRoot: string,
  pm: PackageManager,
  args: readonly string[],
  options: RunToolOptions = {},
): ToolRunResult {
  const spawnOptions = baseSpawnOptions(options, projectRoot);
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const command = `${pm} ${args.join(" ")}`.trim();
    const result = spawnSync("cmd.exe", ["/d", "/s", "/c", command], {
      ...spawnOptions,
      shell: false,
    });
    return {
      status: result.status ?? 129,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
  const result = spawnSync(pm, [...args], { ...spawnOptions, shell: false });
  return {
    status: result.status ?? 129,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/**
 * Runs a tool found on the system PATH (node, pnpm, git, npm, …).
 * POSIX spawns the binary directly (`shell: false`); Windows routes one
 * command STRING through `cmd.exe /d /s /c` (`shell: false`, zero DEP0190)
 * so `.cmd` shims resolve without the deprecated spawn-with-shell+args form.
 * `name` must be a fixed literal — never raw user input.
 */
export function runPathTool(
  name: string,
  args: readonly string[],
  options: RunToolOptions = {},
): ToolRunResult {
  const spawnOptions = baseSpawnOptions(options, options.cwd);
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const command = `${name} ${args.join(" ")}`.trim();
    const result = spawnSync("cmd.exe", ["/d", "/s", "/c", command], {
      ...spawnOptions,
      shell: false,
    });
    return {
      status: result.status ?? 129,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
  const result = spawnSync(name, [...args], { ...spawnOptions, shell: false });
  return {
    status: result.status ?? 129,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/**
 * ASYNC tool execution (Task 11B STEP 3/4) — the Promise-based counterpart
 * of `runProjectTool`/`runPathTool`: identical bin resolution and spawn
 * policy, but non-blocking, so concurrent tool stages (`Promise.all` over
 * oxlint + tsc + oxfmt + vitest) genuinely overlap instead of serializing
 * the event loop through blocking `spawnSync` calls.
 */
export async function runProjectToolAsync(
  projectRoot: string,
  pkg: string,
  binName: string,
  args: readonly string[],
  options: RunToolOptions = {},
): Promise<ToolRunResult> {
  const binJs = resolveProjectBinJs(projectRoot, pkg, binName);
  if (binJs !== undefined) {
    const result = await spawnAsync(
      process.execPath,
      [binJs, ...args],
      baseSpawnOptions(options, projectRoot),
      options.timeoutMs,
    );
    if (result.status !== 127 || result.stdout !== "" || result.stderr !== "") {
      return result;
    }
  }
  // Fallback: the `.bin` shim (POSIX shebang / Windows .cmd via cmd.exe).
  const binDir = join(projectRoot, "node_modules", ".bin");
  const posixShim = join(binDir, binName);
  if (process.platform !== "win32" && existsSync(posixShim)) {
    return spawnAsync(
      posixShim,
      [...args],
      baseSpawnOptions(options, projectRoot),
      options.timeoutMs,
    );
  }
  if (process.platform === "win32" && existsSync(`${posixShim}.cmd`)) {
    const command = `${binName} ${args.join(" ")}`.trim();
    return spawnAsync(
      "cmd.exe",
      ["/d", "/s", "/c", command],
      baseSpawnOptions(options, projectRoot),
      options.timeoutMs,
    );
  }
  return { status: 127, stdout: "", stderr: `tool not found: ${binName}` };
}

/** PATH-tool async fallback (mirrors `runPathTool`). */
export async function runPathToolAsync(
  name: string,
  args: readonly string[],
  options: RunToolOptions = {},
): Promise<ToolRunResult> {
  if (process.platform === "win32") {
    const command = `${name} ${args.join(" ")}`.trim();
    return spawnAsync(
      "cmd.exe",
      ["/d", "/s", "/c", command],
      baseSpawnOptions(options, options.cwd),
      options.timeoutMs,
    );
  }
  return spawnAsync(name, [...args], baseSpawnOptions(options, options.cwd), options.timeoutMs);
}

/** One awaited spawn with hard-timeout kill + uniform result capture. */
function spawnAsync(
  command: string,
  args: readonly string[],
  spawnOptions: Record<string, unknown>,
  timeoutMs: number | undefined,
): Promise<ToolRunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, spawnOptions as never);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (status: number): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ status, stdout, stderr });
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += String(chunk);
      if (stdout.length > ((spawnOptions.maxBuffer as number) ?? DEFAULT_MAX_BUFFER)) {
        stdout = stdout.slice(-(((spawnOptions.maxBuffer as number) ?? DEFAULT_MAX_BUFFER) / 2));
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += String(chunk);
      if (stderr.length > ((spawnOptions.maxBuffer as number) ?? DEFAULT_MAX_BUFFER)) {
        stderr = stderr.slice(-(((spawnOptions.maxBuffer as number) ?? DEFAULT_MAX_BUFFER) / 2));
      }
    });
    child.on("error", () => finish(127));
    child.on("close", (code) => finish(code ?? 129));
    if (timeoutMs !== undefined) {
      const timer = setTimeout(() => {
        if (!settled) {
          child.kill("SIGKILL");
          finish(129);
        }
      }, timeoutMs);
      child.on("close", () => clearTimeout(timer));
    }
  });
}

/** Promise-based package-manager install (mirrors `runPackageManager`). */
export async function runPackageManagerAsync(
  projectRoot: string,
  packageManager: PackageManager,
  args: readonly string[],
  options: RunToolOptions = {},
): Promise<ToolRunResult> {
  return runProjectToolAsync(projectRoot, packageManager, packageManager, args, {
    ...options,
    cwd: options.cwd ?? projectRoot,
  });
}

/**
 * Resolves a package's ROOT DIRECTORY from a given module context — without
 * relying on the `./package.json` subpath (Task 11C-Fix STEP 2: Orion's own
 * exports maps expose only `"."`, so `resolve("<pkg>/package.json")` throws
 * `Package subpath './package.json' is not defined by "exports"` inside
 * packed installs). Resolves the package's ENTRY point, then walks up to
 * the directory whose package.json owns it.
 */
export function resolvePackageRoot(fromModulePath: string, packageName: string): string {
  const req = createRequire(fromModulePath);
  let entry: string;
  try {
    entry = req.resolve(packageName);
  } catch (error) {
    throw new Error(`Package not resolvable from context: ${packageName}`, {
      cause: error instanceof Error ? error : new Error(String(error)),
    });
  }
  let dir = dirname(entry);
  for (;;) {
    if (existsSync(join(dir, "package.json"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`Package root not found for ${packageName} (entry: ${entry})`);
    }
    dir = parent;
  }
}
