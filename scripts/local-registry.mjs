#!/usr/bin/env node
/**
 * Zero-touch local Verdaccio dev registry — `pnpm dev:registry`.
 *
 * Boots an ephemeral Verdaccio instance bound to 127.0.0.1:4873, publishes
 * every `@orionstack/*` package into it, and prints copy-paste instructions
 * so the UNPUBLISHED workspace can be consumed anywhere on disk with a
 * single terminal-scoped env var (`npm_config_registry`).
 *
 * Zero-touch guarantees (spec Task 08, Deliverable 1):
 * - ALL state (storage, htpasswd, config, temp .npmrc, logs) lives inside a
 *   fresh `orion-verdaccio-<pid>-<rand>` temp dir under `os.tmpdir()`,
 *   removed on exit (SIGINT/SIGTERM/normal) — repeated runs never collide.
 * - The user's `~/.npmrc` and every global pnpm/npm setting are NEVER read
 *   for auth or modified: the child publish step authenticates through
 *   `npm_config_userconfig=<temp .npmrc>` only. `--smoke` additionally
 *   hashes `~/.npmrc` before/after and fails if the bytes changed.
 * - `@orionstack/*` is local-only (never proxied upstream); everything else
 *   proxies to registry.npmjs.org so `next`, `react`, … resolve cleanly.
 *
 * Usage:
 *   pnpm dev:registry               # build + publish + keep serving
 *   pnpm dev:registry --skip-build  # publish the current dist/ output
 *   pnpm test:local-registry        # --smoke: publish, verify, shut down
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedPackageDirs, stagePackageForPublish } from "./lib/local-publish.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(scriptDir, "..");
const require = createRequire(import.meta.url);

/** Registry identity constants (single source of truth for copy + smoke). */
const HOST = "127.0.0.1";
const PORT = 4873;
const REGISTRY_URL = `http://${HOST}:${PORT}`;
const DEV_USER = "orion-local-dev";
const DEV_PASSWORD = "orion-local-dev";

const args = new Set(process.argv.slice(2));
const SKIP_BUILD = args.has("--skip-build");
const SMOKE = args.has("--smoke");

/** Soft-fail logging (stderr never pollutes any stdout contract). */
function log(message) {
  process.stderr.write(`${message}\n`);
}

/** Fatal with cleanup: throws so the main try/catch stops the child + removes the temp dir. */
function fail(message) {
  throw new Error(message);
}

/** package.json "bin" shape for verdaccio ({".": "path"} or {"name": "path"}). */
function resolveVerdaccioBin() {
  const pkg = require("verdaccio/package.json");
  const binSpec = typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.verdaccio ?? pkg.bin?.["."]);
  if (binSpec === undefined) {
    return fail("cannot resolve the verdaccio binary from its package.json");
  }
  return join(dirname(require.resolve("verdaccio/package.json")), binSpec);
}

/** The ephemeral Verdaccio YAML — every path is inside the temp dir. */
function buildConfig(tempDir) {
  return [
    `storage: ${join(tempDir, "storage")}`,
    "web:",
    "  title: orion-local-dev",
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

/** Hash helper for the ~/.npmrc zero-touch assertion. */
function hashFile(path) {
  if (!existsSync(path)) {
    return "<absent>";
  }
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Runs a command, buffered for summaries (stdout + stderr kept separate). */
function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, {
    cwd: workspaceRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  return {
    ok: result.status === 0,
    output: `${stdout}${stderr}`.trim(),
    stdout,
    stderr,
  };
}

/** Polls /-/ping until Verdaccio answers or the budget is spent. */
async function waitForRegistry(child, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`verdaccio exited early (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(`${REGISTRY_URL}/-/ping`);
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

/**
 * Registers the ephemeral dev user via the couchdb-style PUT and returns the
 * minted JWT (htpasswd plugin creates the user inside the temp dir).
 */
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

/** Copy-paste usage instructions (single-terminal env var, nothing global). */
function printUsage() {
  log("");
  log("  ┌──────────────────────────────────────────────────────────────────┐");
  log(`  │  Orion dev registry live at ${REGISTRY_URL}  (local only)       │`);
  log("  └──────────────────────────────────────────────────────────────────┘");
  log("");
  log("  1) Point THIS terminal at the local registry (auto-resets on close):");
  log("");
  log("     PowerShell:");
  log(`       $env:npm_config_registry = "${REGISTRY_URL}"`);
  log("     Bash/Zsh:");
  log(`       export npm_config_registry="${REGISTRY_URL}"`);
  log("");
  log("  2) Scaffold + run anywhere on disk:");
  log("");
  log("       npx @orionstack/cli@latest my-app");
  log("       cd my-app && pnpm install && pnpm db:push && pnpm dev");
  log("");
  log("  Nothing was written to ~/.npmrc or any global config — closing this");
  log("  process (Ctrl+C) stops the registry and clears the temp dir.");
  log("");
}

/**
 * Fetch with small retries: verdaccio closes keep-alive sockets after its
 * idle timeout, and a request landing on a just-closed socket surfaces as
 * `TypeError: fetch failed` (observed after the ~60 s publish + npm view
 * phase). One backoff-gapped retry is enough to land on a fresh socket.
 */
async function fetchWithRetry(url, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetch(url);
    } catch (error) {
      lastError = error;
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** Smoke checks: published metadata resolves through the local registry. */
async function smokeVerify(tempDir) {
  const expected = (name) =>
    JSON.parse(readFileSync(join(workspaceRoot, "packages", name, "package.json"), "utf8")).version;
  const npmrc = join(tempDir, ".npmrc");
  const env = { ...process.env, npm_config_userconfig: npmrc, npm_config_registry: REGISTRY_URL };
  const checks = [
    { pkg: "@orionstack/cli", expected: expected("cli") },
    { pkg: "@orionstack/core", expected: expected("core") },
  ];
  for (const { pkg, expected } of checks) {
    const view = run("npm", ["view", pkg, "version"], { env });
    if (!view.ok || view.stdout !== expected) {
      throw new Error(
        `smoke: npm view ${pkg} via ${REGISTRY_URL} → ok=${view.ok} stdout=${JSON.stringify(view.stdout)} (expected ${expected}) stderr tail: ${view.stderr.split("\n").slice(-4).join(" | ")}`,
      );
    }
    log(`✓ smoke: ${pkg}@${view.stdout} resolves from ${REGISTRY_URL}`);
  }
  // Raw metadata reachability for both spec-named packages.
  for (const pkg of ["cli", "core"]) {
    const response = await fetchWithRetry(`${REGISTRY_URL}/@orionstack%2f${pkg}`);
    if (!response.ok) {
      throw new Error(
        `smoke: metadata GET for @orionstack/${pkg} failed (HTTP ${response.status})`,
      );
    }
  }
  log(`✓ smoke: metadata endpoints OK for @orionstack/cli and @orionstack/core`);
  // REAL dependency-tree resolution (the step `npm install -g` performs):
  // an unrewritten `workspace:*` protocol in the published manifest crashes
  // npm's idealTree build with a silent exit 1 — catch it here, not in a
  // user's terminal. --dry-run resolves the full tree without writing.
  const resolveProbeDir = join(tempDir, "resolve-probe");
  mkdirSync(resolveProbeDir, { recursive: true });
  const resolveProbe = run(
    "npm",
    [
      "install",
      "--dry-run",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      `@orionstack/cli@${expected("cli")}`,
    ],
    { cwd: resolveProbeDir, env },
  );
  if (!resolveProbe.ok) {
    throw new Error(
      `smoke: dependency-tree resolution of @orionstack/cli failed:\n${resolveProbe.output.slice(-2000)}`,
    );
  }
  log(`✓ smoke: dependency tree of @orionstack/cli resolves through ${REGISTRY_URL}`);
}

/** Main. */
async function main() {
  const homeNpmrc = join(homedir(), ".npmrc");
  const npmrcHashBefore = hashFile(homeNpmrc);

  const tempDir = mkdtempSync(join(tmpdir(), `orion-verdaccio-${process.pid}-`));
  const verdaccioLog = join(tempDir, "verdaccio-stderr.log");

  let child;
  let exitCode = 0;
  // Verdaccio installs its own SIGTERM handling (pino/sonic-boom flush on
  // signal-exit) and ignores plain SIGTERM often enough to leave orphans
  // holding port 4873 — storage is disposable, so SIGKILL immediately.
  const cleanup = () => {
    if (child !== undefined && child.exitCode === null && child.pid !== undefined) {
      try {
        process.kill(child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    rmSync(tempDir, { force: true, recursive: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanup();
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  process.on("exit", () => {
    if (child !== undefined && child.exitCode === null && child.pid !== undefined) {
      try {
        process.kill(child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    rmSync(tempDir, { force: true, recursive: true });
  });

  try {
    // Pre-flight: a stale run still holding the port would silently absorb
    // the boot + token mint (and then 409 on the already-registered user).
    try {
      const stale = await fetch(`${REGISTRY_URL}/-/ping`, { signal: AbortSignal.timeout(1500) });
      if (stale.ok) {
        fail(
          `port ${PORT} is already serving a registry — stop the previous run first ` +
            `(ss -tlnp | grep ${PORT}; verdaccio renames its process to the web title), then retry`,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("already serving")) {
        throw error;
      }
      // expected: nothing listening yet
    }

    writeFileSync(join(tempDir, "config.yaml"), buildConfig(tempDir), "utf8");
    log(`▸ temp dir: ${tempDir}`);
    log(`▸ config:  ${join(tempDir, "config.yaml")} (zero global writes)`);

    if (!SKIP_BUILD) {
      log("▸ building workspace (pnpm build)…");
      const build = run("pnpm", ["build"]);
      if (!build.ok) {
        fail(`pnpm build failed:\n${build.output.slice(-3000)}`);
      }
      log("✓ build complete");
    }

    // Boot Verdaccio as a child (stdout carries its logs — we redirect to file).
    const bin = resolveVerdaccioBin();
    const logStream = (await import("node:fs")).openSync(verdaccioLog, "w");
    child = spawn(
      process.execPath,
      [bin, "--config", join(tempDir, "config.yaml"), "--listen", `${HOST}:${PORT}`],
      {
        cwd: tempDir,
        stdio: ["ignore", logStream, logStream],
        env: process.env,
      },
    );
    log(`▸ booting verdaccio at ${REGISTRY_URL} …`);
    await waitForRegistry(child);
    log("✓ registry is up");

    const token = await mintAuthToken();
    writeFileSync(
      join(tempDir, ".npmrc"),
      `registry=${REGISTRY_URL}\n//${HOST}:${PORT}/:_authToken=${token}\n`,
      "utf8",
    );
    log("✓ ephemeral token minted into the temp .npmrc (user ~/.npmrc untouched)");

    log("▸ publishing @orionstack/* into the local registry…");
    // Per-package `npm publish` instead of `pnpm -r publish`: the npm CLI
    // honors `--no-provenance` from the command line (CLI flags win over
    // package.json publishConfig), while pnpm's recursive publisher drops
    // the flag and the release OIDC provenance fails on a local registry.
    // Packages are STAGED first (npm pack → extract → rewrite `workspace:*`
    // → real versions): `npm publish` does not rewrite pnpm workspace
    // protocols, and an unrewritten manifest makes any downstream npm
    // install die with a silent exit 1 on the unresolvable protocol.
    const stagingRoot = join(tempDir, "staging");
    mkdirSync(stagingRoot, { recursive: true });
    const publishEnv = {
      ...process.env,
      npm_config_userconfig: join(tempDir, ".npmrc"),
      npm_config_registry: REGISTRY_URL,
    };
    const packageDirs = publishedPackageDirs(workspaceRoot);
    for (const name of packageDirs) {
      const { stagedDir, rewrittenCount } = stagePackageForPublish({
        workspaceRoot,
        packageDir: join(workspaceRoot, "packages", name),
        stagingRoot,
      });
      const result = run(
        "npm",
        ["publish", stagedDir, "--registry", REGISTRY_URL, "--no-provenance", "--access", "public"],
        { env: publishEnv },
      );
      if (!result.ok) {
        fail(`npm publish ${name} failed:\n${result.output.slice(-3000)}`);
      }
      const line = result.output.split("\n").find((entry) => entry.startsWith("+ "));
      const rewrittenNote =
        rewrittenCount > 0
          ? ` (rewrote ${rewrittenCount} workspace: spec${rewrittenCount === 1 ? "" : "s"})`
          : "";
      log(`  ${line ?? `+ ${name}`}${rewrittenNote}`);
    }
    log(`✓ published ${packageDirs.length} package(s) from packages/*`);

    if (SMOKE) {
      await smokeVerify(tempDir);
      const npmrcHashAfter = hashFile(homeNpmrc);
      if (npmrcHashAfter !== npmrcHashBefore) {
        throw new Error("smoke: ~/.npmrc changed bytes — zero-touch guarantee violated");
      }
      log("✓ smoke: ~/.npmrc byte-identical (zero-touch verified)");
    } else {
      printUsage();
      log("  (Ctrl+C to stop the registry and clean up)");
      // Keep serving until the operator interrupts — handled by signal handlers.
    }
  } catch (error) {
    exitCode = 1;
    log(`✗ ${error instanceof Error ? error.message : String(error)}`);
    if (existsSync(verdaccioLog)) {
      const tail = readFileSync(verdaccioLog, "utf8").split("\n").slice(-15).join("\n");
      log(`  verdaccio stderr tail:\n${tail}`);
    }
    cleanup();
  }
  if (SMOKE) {
    if (exitCode === 0) {
      log("✓ smoke passed — registry shut down, temp dir removed");
    }
    cleanup();
    // Deterministic exit: verdaccio's handles (logger streams, sockets) can
    // keep the event loop alive after main() returns, which would hang CI.
    process.exit(exitCode);
  }
  if (exitCode !== 0) {
    process.exitCode = exitCode;
    return;
  }
  // Serve mode: keep running until SIGINT/SIGTERM (the child handle keeps the
  // event loop alive; cleanup happens in the signal handlers / process exit).
}

await main();
