#!/usr/bin/env node
/**
 * Real packed-tarball E2E scaffold smoke test — proves Orion's compiled CLI
 * works completely outside the monorepo, exactly like a fresh user hitting
 * `npx create-orion@latest` on the OFFICIAL create-next-app canvas (Task 10D):
 *
 *   1. Builds every workspace (turbo cache makes re-runs cheap).
 *   2. Packs @orionstack/{core,exec,adapters,compiler,ai,security,harness,cli}
 *      via `pnpm pack` (publish-shape verification).
 *   3. `orion init smoke-base --yes --json --no-install` in a clean temp
 *      dir OUTSIDE the repo — the OFFICIAL create-next-app@16.5.3 runs
 *      (pinned dependency) and Orion runs the init recipe chain on top.
 *   4. Proves the official-canvas contract: `.gitignore` + `next.config.ts`
 *      + `favicon.ico` survive from the official CLI, AGENTS.md carries the
 *      official Next.js block + the Orion overlay, zero `@orionstack/*`
 *      deps, zero ESLint leftovers.
 *   4b. `orion init . --yes --json --no-install` scaffolds INTO the current
 *      directory with the name derived from the directory basename.
 *   5. `pnpm install` inside smoke-base (real npm deps only).
 *   6. `pnpm typecheck && pnpm lint && pnpm build && pnpm test` inside the
 *      scaffolded app — with the Tailwind compilation assertion: at least
 *      one non-empty compiled CSS file, ZERO raw `@theme` / `@custom-variant`
 *      / `@apply` directives, and the favicon present.
 *   7. `orion cli search "radius" --json` (real option reflection).
 *   8. `orion doctor --json` (zero failing checks on the fresh canvas).
 *   9. `orion key status --json` (BYOK keystore surface, unkeyed on CI).
 *  10. `orion build "..." --json` fails loudly with exit 2 MISSING_API_KEY
 *      when unkeyed (zero offline guessing) AND the top-level envelope reads
 *      `ok: false` (Task 10D STEP 5 envelope rule).
 *  11. `orion check <app> --json` — ALL stages (lint + oxfmt + tsc + tests
 *      included) pass IMMEDIATELY on the fresh scaffold.
 *
 * Usage: `pnpm test:cli-smoke` (or `node scripts/cli-e2e-smoke.mjs`).
 * Env: ORION_SMOKE_KEEP=1 keeps the temp dirs for post-mortem.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEEP = process.env.ORION_SMOKE_KEEP === "1";
const PACKAGES = ["core", "exec", "adapters", "compiler", "ai", "security", "harness", "cli"];

/** Fail fast with a clear label. */
function must(ok, label, detail = "") {
  if (!ok) {
    console.error(`\n✗ SMOKE FAIL: ${label}${detail === "" ? "" : `\n${detail}`}`);
    if (KEEP) {
      console.log(`ORION_SMOKE_KEEP=1 — temp dirs kept:\n${tempDirs.join("\n")}`);
    } else {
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

async function main() {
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
  // Task 11A: the shadcn canvas is NOT part of init — `orion build` runs the
  // official shadcn recipe (init --preset) when the canvas is missing.
  must(
    !initEnvelope.data.files.written.includes("components.json"),
    "components.json must NOT be written by init (the build-time shadcn recipe owns it)",
  );
  must(
    initEnvelope.data.scaffold?.recipes?.length === 4,
    "the init recipe chain (nextjs-app, oxc-quality, vitest, orion-agent-docs) must report 4 runs",
    JSON.stringify(initEnvelope.data.scaffold?.recipes),
  );
  console.log(`  files=${initEnvelope.data.files.written.length}`);

  const appDir = join(outDir, "smoke-base");

  // ── 4. Official-scaffold + zero-lock-in contract ────────────────────
  step("4. Official canvas contract: .gitignore, next.config.ts, favicon, agent docs, zero ESLint");
  must(existsSync(join(appDir, ".gitignore")), "official .gitignore must survive the scaffold");
  must(existsSync(join(appDir, "next.config.ts")), "official next.config.ts must survive");
  must(
    readFileSync(join(appDir, "next.config.ts"), "utf8").includes("@tailwindcss/turbopack"),
    "official Tailwind v4 turbopack wiring must be present (no hand-authored postcss)",
  );
  must(existsSync(join(appDir, "src", "app", "favicon.ico")), "official favicon.ico must exist");
  must(existsSync(join(appDir, "AGENTS.md")), "AGENTS.md must ship");
  must(existsSync(join(appDir, "CLAUDE.md")), "CLAUDE.md must ship");
  const appPackage = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  // Task 10E STEP 3: jsdom polyfills are wired + jest-dom ships in devDeps.
  must(existsSync(join(appDir, "vitest.setup.ts")), "vitest.setup.ts overlay must ship");
  must(
    readFileSync(join(appDir, "vitest.config.ts"), "utf8").includes("setupFiles"),
    "overlay vitest.config.ts must wire setupFiles",
  );
  must(
    appPackage.devDependencies?.["@testing-library/jest-dom"] !== undefined,
    "@testing-library/jest-dom must ship in the scaffold devDependencies",
  );
  // Task 10E STEP 3/5: runtime artifacts are gitignored.
  const gitignoreText = readFileSync(join(appDir, ".gitignore"), "utf8");
  for (const entry of [
    ".orion/dev.pid",
    ".orion/dev.log",
    "tsconfig.tsbuildinfo",
    "*.tsbuildinfo",
  ]) {
    must(
      gitignoreText.split("\n").some((line) => line.trim() === entry),
      `.gitignore must ignore ${entry}`,
    );
  }
  // Task 10E STEP 6: the agent skill guide ships in BOTH skill dirs.
  must(
    existsSync(join(appDir, ".agents/skills/orion/SKILL.md")) &&
      existsSync(join(appDir, ".claude/skills/orion/SKILL.md")),
    "agent SKILL.md overlays (.agents + .claude) must ship",
  );
  must(
    readFileSync(join(appDir, ".agents/skills/orion/SKILL.md"), "utf8").includes(
      "orion dev start --open --json",
    ),
    "the scaffold SKILL.md carries the 4-step fast path",
  );
  const agentsDoc = readFileSync(join(appDir, "AGENTS.md"), "utf8");
  must(
    agentsDoc.includes("BEGIN:nextjs-agent-rules"),
    "AGENTS.md must carry the official Next.js agent block (untouched)",
  );
  must(
    !existsSync(join(appDir, "eslint.config.mjs")),
    "official eslint.config.mjs must be stripped (oxlint replaces ESLint)",
  );
  must(
    !existsSync(join(appDir, ".mcp.json")),
    ".mcp.json must NOT be emitted (Task 10B CLI-first)",
  );
  must(!existsSync(join(appDir, "orion.json")), "v3 canvas ships no orion.json");
  must(!existsSync(join(appDir, ".gitkeep")), "canvas must ship zero .gitkeep files");
  const appDeps = JSON.stringify(appPackage);
  must(!appDeps.includes("@orionstack/"), "canvas must ship ZERO @orionstack/* dependencies");
  must(appPackage.devDependencies?.eslint === undefined, "ESLint devDependencies must be stripped");

  // ── 4b. `orion init .` scaffolds into the current directory ─────────
  step("4b. orion init . --yes --json (name derived from the directory basename)");
  const dotDir = tempDir("orion-smoke-dot-");
  const dotInit = run(
    "orion init .",
    process.execPath,
    [bin, "init", ".", "--yes", "--json", "--no-install"],
    { cwd: dotDir },
  );
  must(dotInit.ok, "orion init . failed", dotInit.stderr.slice(-2000));
  const dotEnvelope = JSON.parse(dotInit.stdout);
  must(dotEnvelope.ok === true, "init . envelope must be ok:true", dotInit.stdout.slice(0, 400));
  const expectedName = dotDir
    .split(/[\\/]+/)
    .pop()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  must(
    dotEnvelope.data.projectName === expectedName,
    "project name must derive from the directory basename",
    JSON.stringify({ projectName: dotEnvelope.data.projectName, expected: expectedName }),
  );
  must(
    existsSync(join(dotDir, "package.json")) && existsSync(join(dotDir, "vitest.config.ts")),
    "init . must scaffold into the current directory",
  );
  must(
    dotEnvelope.data.scaffold?.source === "defaults" && dotEnvelope.data.scaffold?.ran === true,
    "init . must report official scaffold provenance (unkeyed → defaults)",
    JSON.stringify(dotEnvelope.data.scaffold),
  );

  // ── 4c. orion recipe list/inspect (Task 11A CLI surface) ────────────
  step("4c. orion recipe list --json + inspect shadcn --json");
  const recipeList = run("orion recipe list", process.execPath, [bin, "recipe", "list", "--json"], {
    cwd: appDir,
  });
  must(recipeList.ok, "orion recipe list failed", recipeList.stderr.slice(-1500));
  const recipeListEnvelope = JSON.parse(recipeList.stdout);
  must(recipeListEnvelope.ok === true, "recipe list envelope must be ok:true");
  const recipeIds = recipeListEnvelope.data.recipes.map((entry) => entry.id);
  for (const id of ["nextjs-app", "shadcn", "oxc-quality", "vitest", "orion-agent-docs"]) {
    must(recipeIds.includes(id), `recipe library must include ${id}`);
  }
  const recipeInspect = run(
    "orion recipe inspect",
    process.execPath,
    [bin, "recipe", "inspect", "shadcn", "--json"],
    { cwd: appDir },
  );
  must(recipeInspect.ok, "orion recipe inspect shadcn failed", recipeInspect.stderr.slice(-1500));
  const inspectEnvelope = JSON.parse(recipeInspect.stdout);
  must(
    inspectEnvelope.data.recipe.targets.length === 2,
    "shadcn recipe must expose hierarchical targets (next-app-router, vite-or-start)",
  );

  // ── 5. pnpm install (real npm deps only) ────────────────────────────
  step("5. pnpm install in the scaffolded app");
  const install = run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], { cwd: appDir });
  must(install.ok, "pnpm install failed in the scaffolded app", install.stderr.slice(-4000));
  must(!install.stderr.includes("node-gyp rebuild"), "unexpected node-gyp source build");

  // ── 6. The canvas must typecheck, lint, build, and pass its tests ───
  step("6. pnpm typecheck && pnpm lint && pnpm build && pnpm test (scaffolded app)");
  const appTypecheck = run("app typecheck", "pnpm", ["typecheck"], { cwd: appDir });
  must(appTypecheck.ok, "scaffolded app typecheck failed");
  const appLint = run("app lint", "pnpm", ["lint"], { cwd: appDir });
  must(appLint.ok, "scaffolded app lint failed");
  const appBuild = run("app build", "pnpm", ["build"], { cwd: appDir });
  must(appBuild.ok, "scaffolded app next build failed");
  // Task 10E STEP 2: zero DEP0190 shell-deprecation warnings anywhere.
  for (const result of [appTypecheck, appLint, appBuild, install]) {
    must(
      !`${result.stdout}\n${result.stderr}`.includes("DEP0190"),
      "zero DEP0190 shell:true deprecation warnings are tolerated",
    );
  }
  const test = run("app test", "pnpm", ["test"], { cwd: appDir });
  must(test.ok, "scaffolded app vitest suite failed", test.stderr.slice(-4000));
  must(
    !`${test.stdout}\n${test.stderr}`.includes("ResizeObserver is not defined"),
    "jsdom tests must never hit ResizeObserver is not defined (polyfill wired)",
  );

  // ── 6b. Tailwind v4 compilation assertion (Task 10D STEP 1.5) ───────
  step("6b. Compiled CSS exists, zero raw Tailwind directives, favicon present");
  const cssFiles = [];
  collectFilesByExtension(join(appDir, ".next"), cssFiles, ".css");
  must(cssFiles.length > 0, "next build must emit at least one compiled CSS file");
  let compiledCssBytes = 0;
  for (const cssFile of cssFiles) {
    const content = readFileSync(cssFile, "utf8");
    compiledCssBytes += content.length;
    for (const raw of ["@theme", "@custom-variant", "@apply"]) {
      must(
        !content.includes(raw),
        `compiled CSS must contain zero raw ${raw} directives`,
        `${cssFile}: ${content.slice(0, 300)}`,
      );
    }
  }
  must(compiledCssBytes > 0, "compiled CSS must be non-empty");
  const builtFiles = [];
  collectFiles(join(appDir, ".next"), builtFiles);
  must(
    // Next 16 emits `.next/server/app/favicon.ico` as a ROUTE DIRECTORY plus
    // the real icon bytes under `.next/static/media/*.ico` — assert the file.
    builtFiles.some((file) => file.endsWith(".ico") && !file.includes("favicon.ico/")),
    "the official favicon must survive the production build",
  );
  console.log(`  compiled CSS files=${cssFiles.length} bytes=${compiledCssBytes}`);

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

  // ── 7b. Detached dev lifecycle contract (Task 10E STEP 5) ───────────
  step("7b. orion dev status/stop --json (pid-file contract on a fresh canvas)");
  const devStatus = run("orion dev status", process.execPath, [bin, "dev", "status", "--json"], {
    cwd: appDir,
  });
  must(devStatus.ok, "orion dev status failed", devStatus.stderr.slice(-2000));
  const devStatusEnvelope = JSON.parse(devStatus.stdout);
  must(
    devStatusEnvelope.data.running === false,
    "dev status must report running:false with no pid file",
    devStatus.stdout.slice(0, 300),
  );
  const devStop = run("orion dev stop", process.execPath, [bin, "dev", "stop", "--json"], {
    cwd: appDir,
  });
  must(devStop.ok, "orion dev stop failed", devStop.stderr.slice(-2000));
  must(
    JSON.parse(devStop.stdout).data.stopped === false,
    "dev stop with no pid file reports stopped:false",
  );

  // ── 7b-2. Incremental-port dev start contract (Task 10H STEP 1) ─────
  step("7b-2. orion dev start --json boots on a free port + trace + verified app");
  // Occupy the default port with a real dummy listener: Orion must SKIP it
  // and never mistake the dummy's 200 for its own readiness.
  const dummyPort = 3000;
  const dummy = spawn(
    process.execPath,
    [
      "-e",
      `require("node:http").createServer((q,s)=>{s.writeHead(200);s.end("another app")}).listen(${dummyPort},"127.0.0.1")`,
    ],
    { stdio: "ignore" },
  );
  await new Promise((resolveSleep) => setTimeout(resolveSleep, 800));
  let devServerPid;
  try {
    const devStart = run("orion dev start", process.execPath, [bin, "dev", "start", "--json"], {
      cwd: appDir,
      timeout: 150_000,
    });
    must(devStart.ok, "orion dev start failed", devStart.stderr.slice(-2500));
    const devStartEnvelope = JSON.parse(devStart.stdout);
    must(devStartEnvelope.ok === true, "dev start envelope must be ok:true");
    must(
      devStartEnvelope.data.port > dummyPort,
      `dev start must auto-advance past the busy port ${dummyPort}`,
      JSON.stringify(devStartEnvelope.data).slice(0, 300),
    );
    must(
      devStartEnvelope.data.skippedBusyPorts.includes(dummyPort),
      "the busy port must be recorded in skippedBusyPorts",
    );
    must(
      devStartEnvelope.data.url === `http://127.0.0.1:${devStartEnvelope.data.port}`,
      "the envelope url must carry the SELECTED port",
    );
    const stepNames = devStartEnvelope.data.trace.map((entry) => entry.step);
    must(
      JSON.stringify(stepNames) ===
        JSON.stringify([
          "port_select",
          "server_boot",
          "http_ready",
          "browser_open",
          "app_verified",
        ]),
      `dev start trace must record every step in order: ${stepNames.join(" → ")}`,
    );
    for (const traceStep of devStartEnvelope.data.trace) {
      must(traceStep.ok === true, `trace step ${traceStep.step} must be ok:true`);
    }
    must(
      devStartEnvelope.data.trace.at(-1).hasErrorOverlay === false,
      "app_verified must confirm a healthy app render (no error overlay)",
    );
    devServerPid = devStartEnvelope.data.pid;
    // `dev status` must see the healthy server on the SELECTED port.
    const devStatus2 = run("orion dev status", process.execPath, [bin, "dev", "status", "--json"], {
      cwd: appDir,
    });
    must(devStatus2.ok, "orion dev status (running) failed", devStatus2.stderr.slice(-1500));
    const runningEnvelope = JSON.parse(devStatus2.stdout);
    must(
      runningEnvelope.data.running === true &&
        runningEnvelope.data.healthy === true &&
        runningEnvelope.data.url === devStartEnvelope.data.url,
      "dev status must report the live server healthy on the selected port",
      JSON.stringify(runningEnvelope.data).slice(0, 300),
    );
  } finally {
    run("orion dev stop", process.execPath, [bin, "dev", "stop", "--json"], {
      cwd: appDir,
      timeout: 30_000,
    });
    dummy.kill("SIGKILL");
    void devServerPid;
  }

  // ── 7c. orion skill install (Task 10E STEP 6) ───────────────────────
  step("7c. orion skill install --json installs the agent fast-path guide");
  const skillInstall = run(
    "orion skill install",
    process.execPath,
    [bin, "skill", "install", "--json"],
    { cwd: appDir, env: { ...process.env, HOME: appDir } },
  );
  must(skillInstall.ok, "orion skill install failed", skillInstall.stderr.slice(-2000));
  const skillEnvelope = JSON.parse(skillInstall.stdout);
  must(skillEnvelope.ok === true, "skill install envelope must be ok:true");
  must(
    skillEnvelope.data.installed.length === 2,
    "skill install must install into both agent skill dirs",
    JSON.stringify(skillEnvelope.data),
  );
  must(
    existsSync(join(appDir, ".agents/skills/orion/SKILL.md")) &&
      existsSync(join(appDir, ".claude/skills/orion/SKILL.md")),
    "skill install wrote both HOME skill files",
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
  // Task 11A: a fresh init has NO canvas — `orion build` creates it via the
  // official shadcn recipe. Doctor WARNs (never fails) until the first build.
  must(
    canvasCheck?.status === "warn",
    "doctor must WARN (not fail) on the fresh canvas-less scaffold",
    JSON.stringify(canvasCheck),
  );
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
  must(
    buildEnvelope.ok === false,
    "the top-level failure envelope MUST read ok:false (never ok:true with a non-zero exit)",
    JSON.stringify(buildEnvelope).slice(0, 200),
  );

  // ── 11. FULL security + quality gate on the fresh scaffold ──────────
  step("11. orion check (ALL stages pass immediately on the fresh scaffold)");
  const check = run("orion check", process.execPath, [bin, "check", appDir, "--json"], {
    cwd: workspaceRoot,
  });
  must(check.ok, "orion check failed on the scaffolded app", check.stderr.slice(-4000));
  const checkEnvelope = JSON.parse(check.stdout);
  must(checkEnvelope.ok === true, "check envelope must be ok:true", check.stdout.slice(0, 500));
  const failedStages = checkEnvelope.data.stages.filter((entry) => entry.status === "fail");
  must(
    failedStages.length === 0,
    "check must report zero failing stages",
    JSON.stringify(failedStages),
  );
  const warnedStages = checkEnvelope.data.stages.filter((entry) => entry.status === "warn");
  must(
    warnedStages.every((entry) => entry.id === "static-security"),
    "only static-security informational warnings are acceptable (no missing-repository-field on private apps)",
    JSON.stringify(warnedStages),
  );

  cleanup();
  console.log(
    `\n✔ SMOKE PASS — full init → verify → install → build → reflect → doctor → check cycle in ${Math.round((Date.now() - startedAt) / 1000)}s`,
  );
}

/** Recursively collects files with a given extension inside dir. */
function collectFilesByExtension(dir, acc, ext) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "cache") continue;
      collectFilesByExtension(join(dir, entry.name), acc, ext);
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      acc.push(join(dir, entry.name));
    }
  }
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

main().catch((error) => {
  console.error("\n✗ SMOKE CRASH:", error);
  cleanup();
  process.exit(1);
});
