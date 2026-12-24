#!/usr/bin/env node
/**
 * Real packed-tarball E2E scaffold smoke test — proves Orion's compiled CLI
 * works completely outside the monorepo, exactly like a fresh user hitting
 * `npx create-orion@latest` on the v3 clean-room base canvas:
 *
 *   1. Builds every workspace (turbo cache makes re-runs cheap).
 *   2. Packs @orionstack/{core,adapters,compiler,ai,security,harness,cli}
 *      via `pnpm pack` (publish-shape verification).
 *   3. `orion init smoke-base --yes --json --no-install` in a clean temp
 *      dir OUTSIDE the repo.
 *   4. Proves the canvas is zero-lock-in: zero `@orionstack/*` deps in the
 *      scaffolded package.json, agent docs shipped, no `.gitkeep`, no
 *      `.mcp.json` (Task 10B CLI-first).
 *   5. `pnpm install` inside smoke-base (real npm deps only).
 *   6. `pnpm typecheck && pnpm lint && pnpm build && pnpm test` inside the
 *      scaffolded app (the untouched canvas compiles + its suite passes).
 *   7. `orion cli search "radius" --json` (real option reflection against
 *      the app's installed libraries).
 *   8. `orion doctor --json` (zero failing checks on the fresh canvas).
 *   9. `orion key status --json` (BYOK keystore surface, unkeyed on CI).
 *  10. `orion build "..." --json` fails loudly with exit 2 MISSING_API_KEY
 *      when unkeyed (zero offline guessing).
 *  11. `orion check <app> --json` (zero failing security stages).
 *
 * Usage: `pnpm test:cli-smoke` (or `node scripts/cli-e2e-smoke.mjs`).
 * Env: ORION_SMOKE_KEEP=1 keeps the temp dirs for post-mortem.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEEP = process.env.ORION_SMOKE_KEEP === "1";
const PACKAGES = ["core", "adapters", "compiler", "ai", "security", "harness", "cli"];

/** Fail fast with a clear label. */
function must(ok, label, detail = "") {
  if (!ok) {
    console.error(`\n✗ SMOKE FAIL: ${label}${detail === "" ? "" : `\n${detail}`}`);
    if (!KEEP) {
      cleanup();
    }
    process.exit(1);
  }
}

/** Runs a command, returning { ok, stdout, stderr, status }. */
function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  const ok = result.status === 0;
  if (!ok) {
    console.error(`── ${label} failed (exit ${result.status}) ──`);
    console.error(`stdout: ${result.stdout?.slice(-4000) ?? ""}`);
    console.error(`stderr: ${result.stderr?.slice(-4000) ?? ""}`);
  }
  return { ok, stdout: result.stdout ?? "", stderr: result.stderr ?? "", status: result.status };
}

function step(label) {
  console.log(`\n◆ ${label}`);
}

const tempDirs = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function cleanup() {
  if (KEEP) {
    console.log(`\nORION_SMOKE_KEEP=1 — temp dirs kept:\n${tempDirs.join("\n")}`);
    return;
  }
  for (const dir of tempDirs) {
    rmSync(dir, { force: true, recursive: true });
  }
}

function main() {
  const startedAt = Date.now();
  console.log("Orion CLI packed-tarball E2E scaffold smoke (v3 base canvas)");
  console.log(`workspace: ${workspaceRoot}`);

  // ── 0. Preflight ────────────────────────────────────────────────────
  step("0. Preflight (node >= 22.12, pnpm available)");
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  must(nodeMajor >= 22, "node >= 22 required", `found ${process.versions.node}`);
  must(run("pnpm version", "pnpm", ["--version"]).ok, "pnpm must be on PATH");

  // ── 1. Build workspaces ─────────────────────────────────────────────
  step("1. Build every workspace (turbo)");
  must(run("pnpm build", "pnpm", ["build"], { cwd: workspaceRoot }).ok, "pnpm build failed");

  const packDir = tempDir("orion-smoke-pack-");

  // ── 2. Pack the seven released packages ─────────────────────────────
  step("2. Pack @orionstack/* tarballs (publish-shape verification)");
  const tarballs = {};
  for (const pkg of PACKAGES) {
    const result = run(
      `pnpm pack ${pkg}`,
      "pnpm",
      ["--filter", `@orionstack/${pkg}`, "pack", "--pack-destination", packDir],
      {
        cwd: workspaceRoot,
      },
    );
    must(result.ok, `pnpm pack @orionstack/${pkg} failed`, result.stderr.slice(-2000));
  }
  for (const file of readdirSync(packDir)) {
    if (file.endsWith(".tgz")) {
      for (const pkg of PACKAGES) {
        // pnpm names tarballs with the scope stripped: orionstack-cli-0.1.0.tgz
        if (file === `orionstack-${pkg}-0.1.0.tgz`) {
          tarballs[`@orionstack/${pkg}`] = join(packDir, file);
        }
      }
    }
  }
  must(
    Object.keys(tarballs).length === PACKAGES.length,
    "not all tarballs were packed",
    JSON.stringify(Object.keys(tarballs)),
  );
  for (const [name, path] of Object.entries(tarballs)) {
    console.log(
      `  ${name} → ${relative(workspaceRoot, path)} (${Math.round(readFileSync(path).length / 1024)} kB)`,
    );
  }

  const outDir = tempDir("orion-smoke-app-");

  // ── 3. orion init from the packed binary ────────────────────────────
  step("3. orion init smoke-base (packed CLI, outside the monorepo)");
  const bin = join(workspaceRoot, "packages", "cli", "dist", "bin.mjs");
  must(existsSync(bin), "packages/cli/dist/bin.mjs missing (build failed)");
  const init = run(
    "orion init",
    process.execPath,
    [bin, "init", "smoke-base", "--yes", "--json", "--no-install"],
    { cwd: outDir },
  );
  must(init.ok, "orion init failed", init.stderr.slice(-2000));
  const initEnvelope = JSON.parse(init.stdout);
  must(initEnvelope.ok === true, "init --json envelope must be ok:true", init.stdout.slice(0, 400));
  must(initEnvelope.data.files.written.includes("package.json"), "package.json must be written");
  must(
    initEnvelope.data.files.written.includes("components.json"),
    "components.json (shadcn v4) must be written",
  );
  console.log(`  files=${initEnvelope.data.files.written.length}`);

  const appDir = join(outDir, "smoke-base");

  // ── 4. Zero-lock-in canvas proof ────────────────────────────────────
  step("4. Canvas contract: zero @orionstack/* deps, agent docs, no .gitkeep");
  const appPackage = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  const appDeps = JSON.stringify(appPackage);
  must(!appDeps.includes("@orionstack/"), "canvas must ship ZERO @orionstack/* dependencies");
  must(existsSync(join(appDir, "AGENTS.md")), "AGENTS.md must ship");
  must(existsSync(join(appDir, "CLAUDE.md")), "CLAUDE.md must ship");
  must(
    !existsSync(join(appDir, ".mcp.json")),
    ".mcp.json must NOT be emitted (Task 10B CLI-first)",
  );
  const agentDocs = readFileSync(join(appDir, "AGENTS.md"), "utf8");
  must(!/\bmcp\b/i.test(agentDocs), "AGENTS.md must make zero MCP mentions");
  const keepFiles = [];
  collectFiles(appDir, keepFiles);
  must(
    keepFiles.every((file) => !file.endsWith(".gitkeep")),
    "canvas must ship zero .gitkeep files",
  );
  must(!existsSync(join(appDir, "orion.json")), "v3 canvas ships no orion.json");

  // ── 5. pnpm install (real npm deps only) ────────────────────────────
  step("5. pnpm install in the scaffolded app");
  const install = run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], { cwd: appDir });
  must(install.ok, "pnpm install failed in the scaffolded app", install.stderr.slice(-4000));
  must(!install.stderr.includes("node-gyp rebuild"), "unexpected node-gyp source build");

  // ── 6. The canvas must typecheck, lint, build, and pass its tests ───
  step("6. pnpm typecheck && pnpm lint && pnpm build && pnpm test (scaffolded app)");
  must(
    run("app typecheck", "pnpm", ["typecheck"], { cwd: appDir }).ok,
    "scaffolded app typecheck failed",
  );
  must(run("app lint", "pnpm", ["lint"], { cwd: appDir }).ok, "scaffolded app lint failed");
  must(run("app build", "pnpm", ["build"], { cwd: appDir }).ok, "scaffolded app next build failed");
  const test = run("app test", "pnpm", ["test"], { cwd: appDir });
  must(test.ok, "scaffolded app vitest suite failed", test.stderr.slice(-4000));

  // ── 7. Real option reflection against the installed app ─────────────
  step("7. orion cli search 'radius' --json (reflection against installed libs)");
  const search = run(
    "orion cli search",
    process.execPath,
    [bin, "cli", "search", "radius", "--json"],
    {
      cwd: appDir,
    },
  );
  must(search.ok, "orion cli search failed", search.stderr.slice(-4000));
  const searchEnvelope = JSON.parse(search.stdout);
  must(searchEnvelope.ok === true, "search envelope must be ok:true");
  must(
    searchEnvelope.data.totalOptions > 0,
    "the registry must reflect options from the app's installed libraries",
  );
  const hitKeys = searchEnvelope.data.hits.map((hit) => hit.key);
  must(
    hitKeys.includes("shadcn__radius") || hitKeys.includes("tailwind__radius"),
    "radius options must be reflected",
    JSON.stringify(hitKeys.slice(0, 10)),
  );
  must(
    typeof searchEnvelope.data.libraries.nextjs === "string",
    "the app's installed next version must be stamped",
    JSON.stringify(searchEnvelope.data.libraries),
  );

  // ── 8. Doctor on the fresh canvas ───────────────────────────────────
  step("8. orion doctor --json (zero failing checks on the fresh canvas)");
  const doctor = run("orion doctor", process.execPath, [bin, "doctor", "--json"], { cwd: appDir });
  must(doctor.ok, "orion doctor failed (exit non-zero)", doctor.stderr.slice(-4000));
  const doctorEnvelope = JSON.parse(doctor.stdout);
  must(doctorEnvelope.ok === true, "doctor envelope must be ok:true");
  const failedChecks = doctorEnvelope.data.checks.filter((entry) => entry.status === "fail");
  must(
    failedChecks.length === 0,
    "doctor must report zero failing checks",
    JSON.stringify(failedChecks),
  );
  const canvasCheck = doctorEnvelope.data.checks.find((entry) => entry.id === "base-canvas");
  must(canvasCheck?.status === "pass", "doctor must see the shadcn canvas");
  const lockInCheck = doctorEnvelope.data.checks.find((entry) => entry.id === "zero-lock-in");
  must(lockInCheck?.status === "pass", "doctor must confirm zero lock-in");

  // ── 9. BYOK keystore surface on the fresh canvas ────────────────────
  step("9. orion key status --json (unkeyed probe, zero key bytes)");
  const keyStatus = run("orion key status", process.execPath, [bin, "key", "status", "--json"], {
    cwd: appDir,
    env: {
      ...process.env,
      HOME: appDir,
      APPDATA: undefined,
      GOOGLE_GENERATIVE_AI_API_KEY: "",
      GEMINI_API_KEY: "",
    },
  });
  must(keyStatus.ok, "orion key status failed", keyStatus.stderr.slice(-2000));
  const keyEnvelope = JSON.parse(keyStatus.stdout);
  must(keyEnvelope.ok === true, "key status envelope must be ok:true");
  must(
    keyEnvelope.data.provider === "google" &&
      keyEnvelope.data.configured === false &&
      keyEnvelope.data.source === "none",
    "unkeyed probe reports provider=google configured=false source=none",
    JSON.stringify(keyEnvelope.data),
  );

  // ── 10. Unkeyed build guard: exit 2, zero offline guessing ──────────
  step("10. orion build --json fails loudly with exit 2 when unkeyed");
  const unkeyedBuild = run(
    "orion build unkeyed",
    process.execPath,
    [bin, "build", "a small todo tracker", "--json"],
    {
      cwd: appDir,
      env: {
        ...process.env,
        HOME: appDir,
        APPDATA: undefined,
        GOOGLE_GENERATIVE_AI_API_KEY: "",
        GEMINI_API_KEY: "",
      },
    },
  );
  must(
    unkeyedBuild.status === 2,
    "unkeyed orion build must exit 2 (MISSING_API_KEY)",
    `exit ${unkeyedBuild.status} stderr ${unkeyedBuild.stderr.slice(-2000)}`,
  );
  // The failure envelope rides stdout (--json contract); stderr carries the human line.
  const buildEnvelope = JSON.parse(unkeyedBuild.stdout);
  must(
    buildEnvelope.error?.code === "MISSING_API_KEY",
    "failure envelope must carry code=MISSING_API_KEY",
    JSON.stringify(buildEnvelope).slice(0, 400),
  );

  // ── 11. Security gate on the scaffolded app ──────────────────────────
  step("11. orion check (static rules + dep audit on the fresh app)");
  const check = run(
    "orion check",
    process.execPath,
    [bin, "check", appDir, "--skip-lint", "--skip-typecheck", "--skip-tests", "--json"],
    { cwd: workspaceRoot },
  );
  must(check.ok, "orion check failed on the scaffolded app", check.stderr.slice(-4000));
  const checkEnvelope = JSON.parse(check.stdout);
  must(checkEnvelope.ok === true, "check envelope must be ok:true", check.stdout.slice(0, 500));
  const failedStages = checkEnvelope.data.stages.filter((entry) => entry.status === "fail");
  must(
    failedStages.length === 0,
    "check must report zero failing stages",
    JSON.stringify(failedStages),
  );

  cleanup();
  console.log(
    `\n✔ SMOKE PASS — full init → verify → install → build → reflect → doctor → check cycle in ${Math.round((Date.now() - startedAt) / 1000)}s`,
  );
}

/** Recursively collects file paths (for the .gitkeep sweep). */
function collectFiles(dir, acc) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      collectFiles(join(dir, entry.name), acc);
    } else {
      acc.push(join(dir, entry.name));
    }
  }
}

try {
  main();
} catch (error) {
  console.error("\n✗ SMOKE CRASH:", error);
  cleanup();
  process.exit(1);
}
