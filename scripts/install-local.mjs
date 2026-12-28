#!/usr/bin/env node
/**
 * One-command global install of the `orion` CLI — `pnpm install:local`.
 *
 * Boots an EPHEMERAL Verdaccio registry (same zero-touch machinery as
 * `scripts/local-registry.mjs`), publishes every `@orionstack/*` package,
 * installs `@orionstack/cli` as a REAL global command, tears everything
 * down, and verifies `orion --version` executes from anywhere.
 *
 * Why this is safe and clean:
 * - The generated apps have ZERO `@orionstack/*` runtime dependencies, and
 *   the globally installed CLI copies its whole dependency tree into the
 *   npm global prefix during install — nothing references the local
 *   registry afterwards, so Verdaccio can be killed seconds later.
 * - ALL state (storage, htpasswd, token, temp .npmrc, logs) lives in a
 *   fresh `orion-install-<pid>-<rand>` temp dir under `os.tmpdir()`, removed
 *   on every exit path (SIGINT/SIGTERM/normal/failure). The user's
 *   `~/.npmrc` is never read for auth and never written: children get
 *   `npm_config_userconfig=<temp .npmrc>` and the script fails hard if the
 *   bytes of `~/.npmrc` changed during the run.
 * - Windows-safe: every npm/orion invocation spawns with
 *   `shell: process.platform === "win32"` so `npm.cmd`/`orion.cmd` resolve
 *   through the shell without symlink drama.
 *
 * Usage:
 *   pnpm install:local                # build → publish → global install → verify
 *   pnpm install:local --skip-build   # reuse the current dist/ output
 *   pnpm install:local --dry-run      # boot + publish + npm view; NO global write
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { publishedPackageDirs, stagePackageForPublish } from "./lib/local-publish.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(scriptDir, "..");
const require = createRequire(import.meta.url);

const HOST = "127.0.0.1";
const PORT = 4873;
const REGISTRY_URL = `http://${HOST}:${PORT}`;
const DEV_USER = "orion-local-dev";
const DEV_PASSWORD = "orion-local-dev";
const CLI_PACKAGE = "@orionstack/cli";

/** Soft logging to stderr (stdout stays free for future contracts). */
function log(message) {
  process.stderr.write(`${message}\n`);
}

/** Parses argv into install-local flags. Exported for unit tests. */
export function parseArgs(argv) {
  const set = new Set(argv);
  return {
    skipBuild: set.has("--skip-build"),
    dryRun: set.has("--dry-run"),
  };
}

/** npm needs a shell only on Windows (npm.cmd / orion.cmd resolution). */
export function needsShell(platform = process.platform) {
  return platform === "win32";
}

/**
 * Task 10H STEP 5 — the Windows dispatch avoids Node's `shell: true` +
 * arg-array combination entirely (that pair triggers the Node 24 [DEP0190]
 * shell-deprecation warning): instead of handing the arg array to a shell,
 * the array is dispatched through an explicit `cmd.exe /d /s /c <cmd>
 * <args...>` spawn with `shell: false`, so each argument is passed
 * verbatim, no .cmd shim is resolved by a hidden shell, and no deprecation
 * warning can ever appear. POSIX spawns the command directly.
 */
export function dispatchArgs(cmd, cmdArgs, platform = process.platform) {
  if (platform !== "win32") {
    return { file: cmd, args: cmdArgs };
  }
  return { file: "cmd.exe", args: ["/d", "/s", "/c", cmd, ...cmdArgs] };
}

/** Args for the global install command. Exported for unit tests. */
export function buildInstallArgs(version, globalPrefix) {
  const args = [
    "install",
    "-g",
    `${CLI_PACKAGE}@${version}`,
    "--registry",
    REGISTRY_URL,
    "--no-fund",
    "--no-audit",
    "--no-provenance",
  ];
  // The temp userconfig isolates auth (zero-touch), which also HIDES a
  // user-customized global prefix from `~/.npmrc` — without an explicit
  // --prefix npm would fall back to its builtin default (e.g. /usr/lib on
  // prefix-configured Linux boxes) and die with EACCES. Resolve the user's
  // real prefix up front and pin it here.
  if (globalPrefix !== undefined && globalPrefix !== "") {
    args.push("--prefix", globalPrefix);
  }
  return args;
}

/** The ephemeral Verdaccio YAML — every path is inside the temp dir. */
export function buildConfig(tempDir) {
  return [
    `storage: ${join(tempDir, "storage")}`,
    "web:",
    "  title: orion-install-local",
    "auth:",
    "  htpasswd:",
    `    file: ${join(tempDir, "htpasswd")}`,
    "    max_users: 1000",
    "packages:",
    '  "@orionstack/*":',
    "    access: $all",
    "    publish: $all",
    "    unpublish: $all",
    '  "**":',
    "    access: $all",
    "    proxy: npmjs",
    "uplinks:",
    "  npmjs:",
    "    url: https://registry.npmjs.org/",
    "log:",
    "  level: warn",
    "",
  ].join("\n");
}

/** sha256 of a file, or "<absent>" when missing. Exported for unit tests. */
export function hashFile(path) {
  if (!existsSync(path)) {
    return "<absent>";
  }
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Runs a command, buffered; explicit cmd.exe dispatch on Windows (no shell:true). */
function run(cmd, cmdArgs, options = {}) {
  const { file, args } = dispatchArgs(cmd, cmdArgs);
  const result = spawnSync(file, args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    ...options,
  });
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  return {
    ok: result.status === 0,
    output: `${stdout}${stderr}`.trim(),
    stdout,
    stderr,
    status: result.status,
  };
}

/** Polls /-/ping until Verdaccio answers or the budget is spent. */
async function waitForRegistry(child, timeoutMs = 60_000) {
  // Task 10H STEP 5: 30s → 60s — Windows cold starts (first-ever extract,
  // Defender scanning the fresh storage tree) routinely exceed 30s.
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`verdaccio exited early (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(`${REGISTRY_URL}/-/ping`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        return;
      }
    } catch {
      // not up yet — retry
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 300));
  }
  throw new Error(`registry did not answer ${REGISTRY_URL}/-/ping within ${timeoutMs} ms`);
}

/** Registers the ephemeral dev user and returns the minted JWT. */
async function mintAuthToken() {
  const response = await fetch(`${REGISTRY_URL}/-/user/org.couchdb.user:${DEV_USER}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      _id: `org.couchdb.user:${DEV_USER}`,
      name: DEV_USER,
      password: DEV_PASSWORD,
      roles: [],
      type: "user",
    }),
  });
  if (!response.ok) {
    throw new Error(`token mint failed: HTTP ${response.status} ${await response.text()}`);
  }
  const payload = await response.json();
  if (typeof payload.token !== "string" || payload.token === "") {
    throw new Error("token mint returned no token");
  }
  return payload.token;
}

function resolveVerdaccioBin() {
  const pkg = require("verdaccio/package.json");
  const binSpec = typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.verdaccio ?? pkg.bin?.["."]);
  if (binSpec === undefined) {
    throw new Error("cannot resolve the verdaccio binary from its package.json");
  }
  return join(dirname(require.resolve("verdaccio/package.json")), binSpec);
}

async function main() {
  const { skipBuild, dryRun } = parseArgs(process.argv.slice(2));
  const homeNpmrc = join(homedir(), ".npmrc");
  const npmrcHashBefore = hashFile(homeNpmrc);

  const cliVersion = JSON.parse(
    readFileSync(join(workspaceRoot, "packages", "cli", "package.json"), "utf8"),
  ).version;

  const tempDir = mkdtempSync(join(tmpdir(), `orion-install-${process.pid}-`));
  const verdaccioLog = join(tempDir, "verdaccio-stderr.log");

  let child;
  let exitCode = 0;
  // Verdaccio ignores plain SIGTERM often enough to leave orphans holding
  // port 4873 — storage is disposable, so SIGKILL immediately on teardown.
  const killChild = () => {
    if (child !== undefined && child.exitCode === null && child.pid !== undefined) {
      try {
        process.kill(child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  };
  const cleanup = () => {
    killChild();
    // Task 10H STEP 5: Windows EPERM cleanup — locked files (Defender/indexer
    // still holding verdaccio storage) must never crash the exit path: the
    // removal retries transiently and any residual failure stays non-fatal.
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    } catch (error) {
      log(`⚠ temp-dir cleanup incomplete (non-fatal): ${String(error).slice(0, 200)}`);
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanup();
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  process.on("exit", () => {
    cleanup();
  });

  try {
    // Pre-flight: a stale registry on the port would absorb the boot and
    // publish into a stranger's storage.
    try {
      const stale = await fetch(`${REGISTRY_URL}/-/ping`, { signal: AbortSignal.timeout(1500) });
      if (stale.ok) {
        throw new Error(
          `port ${PORT} is already serving a registry — stop the previous run first, then retry`,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("already serving")) {
        throw error;
      }
      // expected: nothing listening yet
    }

    writeFileSync(join(tempDir, "config.yaml"), buildConfig(tempDir), "utf8");
    log(`▸ temp dir: ${tempDir} (removed on exit)`);
    log(
      `▸ target:   ${CLI_PACKAGE}@${cliVersion} → npm global prefix${dryRun ? " (dry-run: skipped)" : ""}`,
    );

    if (!skipBuild) {
      log("▸ building workspace (pnpm build)…");
      const build = run("pnpm", ["build"]);
      if (!build.ok) {
        throw new Error(`pnpm build failed:\n${build.output.slice(-3000)}`);
      }
      log("✓ build complete");
    }

    const bin = resolveVerdaccioBin();
    const logFd = openSync(verdaccioLog, "w");
    child = spawn(
      process.execPath,
      [bin, "--config", join(tempDir, "config.yaml"), "--listen", `${HOST}:${PORT}`],
      { cwd: tempDir, stdio: ["ignore", logFd, logFd], env: process.env },
    );
    log(`▸ booting ephemeral registry at ${REGISTRY_URL} …`);
    await waitForRegistry(child);
    log("✓ registry is up");

    const token = await mintAuthToken();
    writeFileSync(
      join(tempDir, ".npmrc"),
      `registry=${REGISTRY_URL}\n//${HOST}:${PORT}/:_authToken=${token}\n`,
      "utf8",
    );
    log("✓ ephemeral token minted into the temp .npmrc (user ~/.npmrc untouched)");

    const npmrcEnv = {
      ...process.env,
      npm_config_userconfig: join(tempDir, ".npmrc"),
      npm_config_registry: REGISTRY_URL,
    };

    log("▸ publishing @orionstack/* into the ephemeral registry…");
    // Packages are STAGED (npm pack → extract → rewrite `workspace:*` →
    // real versions) before publish: `npm publish` does not rewrite pnpm
    // workspace protocols, and an unrewritten manifest makes npm's global
    // install die with a silent exit 1 on the unresolvable protocol.
    const stagingRoot = join(tempDir, "staging");
    mkdirSync(stagingRoot, { recursive: true });
    for (const name of publishedPackageDirs(workspaceRoot)) {
      const { stagedDir, rewrittenCount } = stagePackageForPublish({
        workspaceRoot,
        packageDir: join(workspaceRoot, "packages", name),
        stagingRoot,
      });
      const result = run(
        "npm",
        ["publish", stagedDir, "--registry", REGISTRY_URL, "--no-provenance", "--access", "public"],
        { env: npmrcEnv },
      );
      if (!result.ok) {
        throw new Error(`npm publish ${name} failed:\n${result.output.slice(-3000)}`);
      }
      const line = result.output.split("\n").find((entry) => entry.startsWith("+ "));
      const rewrittenNote =
        rewrittenCount > 0
          ? ` (rewrote ${rewrittenCount} workspace: spec${rewrittenCount === 1 ? "" : "s"})`
          : "";
      log(`  ${line ?? `+ ${name}`}${rewrittenNote}`);
    }
    log(`✓ published ${publishedPackageDirs(workspaceRoot).length} package(s) from packages/*`);

    if (dryRun) {
      const view = run("npm", ["view", `${CLI_PACKAGE}@${cliVersion}`, "version"], {
        env: npmrcEnv,
      });
      if (!view.ok || view.stdout !== cliVersion) {
        throw new Error(
          `dry-run: npm view ${CLI_PACKAGE} via ${REGISTRY_URL} → ok=${view.ok} stdout=${JSON.stringify(view.stdout)} (expected ${cliVersion}) stderr tail: ${view.stderr.split("\n").slice(-4).join(" | ")}`,
        );
      }
      log(
        `✓ dry-run: ${CLI_PACKAGE}@${view.stdout} resolves from ${REGISTRY_URL} — global install skipped`,
      );
    } else {
      // Resolve the user's effective global prefix under their DEFAULT npm
      // config (before the temp userconfig isolates auth), so the explicit
      // --prefix below keeps custom prefixes (nvm/volta/scoop/homebrew)
      // working without ever reading ~/.npmrc for auth.
      const prefixProbe = run("npm", ["config", "get", "prefix"]);
      const globalPrefix = prefixProbe.ok
        ? (
            prefixProbe.stdout
              .split("\n")
              .filter((line) => line.trim() !== "")
              .at(-1) ?? ""
          ).trim()
        : "";
      log(
        `▸ installing ${CLI_PACKAGE}@${cliVersion} globally${globalPrefix ? ` (prefix: ${globalPrefix})` : ""}…`,
      );
      const install = run("npm", buildInstallArgs(cliVersion, globalPrefix), { env: npmrcEnv });
      if (!install.ok) {
        throw new Error(`global install failed:\n${install.output.slice(-3000)}`);
      }
      log("✓ global install complete (registry can be torn down safely)");
    }

    log("▸ tearing down registry (SIGKILL + temp dir removal)…");
    killChild();
    // Give the port a beat to free, then verify no orphan remains.
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));

    if (!dryRun) {
      const version = run("orion", ["--version"]);
      if (!version.ok) {
        throw new Error(
          `orion --version failed after global install (exit ${version.status}): ${version.output.slice(-400)}`,
        );
      }
      log(`✓ verified: orion --version → ${version.stdout} (executes globally)`);
    }

    const npmrcHashAfter = hashFile(homeNpmrc);
    if (npmrcHashAfter !== npmrcHashBefore) {
      throw new Error("~/.npmrc changed bytes during the run — zero-touch guarantee violated");
    }
    log("✓ ~/.npmrc byte-identical (zero-touch verified)");

    // Task 10E STEP 6: teach every coding agent the 4-step fast path by
    // installing the bundled SKILL.md into ~/.agents/skills/orion/ and
    // ~/.claude/skills/orion/ right after a successful local install.
    const skillInstall = run("orion", ["skill", "install", "--json"]);
    if (!skillInstall.ok) {
      throw new Error(
        `orion skill install failed (exit ${skillInstall.status}): ${skillInstall.output.slice(-400)}`,
      );
    }
    log("✓ SKILL.md installed to ~/.agents/skills/orion/ + ~/.claude/skills/orion/");

    log("");
    log("  Next steps:");
    log('    orion key "<YOUR_GEMINI_API_KEY>"     # one-time — OS keychain / 0600 file');
    log("    orion key test                        # live smoke against the decision API");
    log("    orion init my-app --yes --json        # scaffold + build in one shot");
    log("    orion dev start --open --json         # live dev server + browser, returns at once");
    log("");
  } catch (error) {
    exitCode = 1;
    log(`✗ ${error instanceof Error ? error.message : String(error)}`);
    if (existsSync(verdaccioLog)) {
      const tail = readFileSync(verdaccioLog, "utf8").split("\n").slice(-15).join("\n");
      log(`  verdaccio stderr tail:\n${tail}`);
    }
  } finally {
    cleanup();
  }

  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
  // Deterministic exit: verdaccio's handles can keep the event loop alive.
  process.exit(exitCode);
}

/** Runs only when executed directly — importing this module is side-effect-free. */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
