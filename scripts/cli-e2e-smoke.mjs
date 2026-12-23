#!/usr/bin/env node
/**
 * Real packed-tarball E2E scaffold smoke test — proves Orion's compiled CLI
 * works completely outside the monorepo, exactly like a fresh user hitting
 * `npx create-orion@latest`:
 *
 *   1. Builds every workspace (turbo cache makes re-runs cheap).
 *   2. Packs @orionstack/{core,next,registry,compiler,cli} via `pnpm pack`.
 *   3. `orion init smoke-app --db libsql --deploy vercel --yes --json --no-install`
 *      in a clean temp dir OUTSIDE the repo.
 *   4. Rewrites the scaffolded app's @orionstack/* deps to the packed .tgz
 *      files (direct dependency specifiers — no registry access needed).
 *   5. `pnpm install` (proves zero node-gyp/allow-scripts failures).
 *   6. `orion g feature invoices --fields "title:text,amountCents:integer,status:enum(open|paid)" --json`
 *   7. `orion ui card spotlight --preset apple-editorial --gradient warm-glass --json --overwrite`
 *   8. `orion sync --json` + `orion doctor --json`
 *   9. `pnpm typecheck && pnpm build && pnpm test` inside the scaffolded app
 *      (the mutated Next.js app compiles and its Vitest suite passes).
 *  10. `orion eject --yes --json` → re-runs `pnpm typecheck && pnpm build`
 *      (proves zero @orionstack/* lock-in).
 *
 * Usage: `pnpm test:cli-smoke` (or `node scripts/cli-e2e-smoke.mjs`).
 * Env: ORION_SMOKE_KEEP=1 keeps the temp dirs for post-mortem.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEEP = process.env.ORION_SMOKE_KEEP === "1";
const PACKAGES = ["core", "next", "registry", "compiler", "cli"];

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
  console.log("Orion CLI packed-tarball E2E scaffold smoke");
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

  // ── 2. Pack the five packages ───────────────────────────────────────
  step("2. Pack @orionstack/* tarballs");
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
  step("3. orion init smoke-app (packed CLI, outside the monorepo)");
  const bin = join(workspaceRoot, "packages", "cli", "dist", "bin.mjs");
  must(existsSync(bin), "packages/cli/dist/bin.mjs missing (build failed)");
  const init = run(
    "orion init",
    process.execPath,
    [
      bin,
      "init",
      "smoke-app",
      "--db",
      "libsql",
      "--deploy",
      "vercel",
      "--yes",
      "--json",
      "--no-install",
    ],
    { cwd: outDir },
  );
  must(init.ok, "orion init failed", init.stderr.slice(-2000));
  const initEnvelope = JSON.parse(init.stdout);
  must(initEnvelope.ok === true, "init --json envelope must be ok:true", init.stdout.slice(0, 400));
  must(initEnvelope.data.files.written.includes("orion.json"), "orion.json must be written");
  must(initEnvelope.data.preset.startsWith("a"), "preset must use the v1 version char");
  console.log(
    `  preset=${initEnvelope.data.preset}, files=${initEnvelope.data.files.written.length}`,
  );

  const appDir = join(outDir, "smoke-app");

  // ── 4. Rewrite @orionstack/* deps to the packed tarballs ────────────
  step("4. Rewrite app deps to packed tarballs (no registry access)");
  const packageJsonPath = join(appDir, "package.json");
  const appPackage = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const fileSpec = (tgzPath) => `file:${relative(appDir, tgzPath).split("\\").join("/")}`;
  for (const [name, tgzPath] of Object.entries(tarballs)) {
    if (appPackage.dependencies?.[name] !== undefined) {
      appPackage.dependencies[name] = fileSpec(tgzPath);
    }
    if (appPackage.devDependencies?.[name] !== undefined) {
      appPackage.devDependencies[name] = fileSpec(tgzPath);
    }
  }
  // Belt and braces: force every transitive @orionstack/* resolution too.
  appPackage.pnpm = {
    ...appPackage.pnpm,
    overrides: Object.fromEntries(
      Object.entries(tarballs).map(([name, tgzPath]) => [name, fileSpec(tgzPath)]),
    ),
  };
  writeFileSync(packageJsonPath, `${JSON.stringify(appPackage, null, 2)}\n`);

  // ── 5. pnpm install (native builds must stay prebuilt) ──────────────
  step("5. pnpm install in the scaffolded app");
  const install = run("pnpm install", "pnpm", ["install", "--no-frozen-lockfile"], { cwd: appDir });
  must(install.ok, "pnpm install failed in the scaffolded app", install.stderr.slice(-4000));
  must(!install.stderr.includes("node-gyp rebuild"), "unexpected node-gyp source build");

  // ── 6-8. Generate, sync, doctor against the installed app ───────────
  step("6. orion g feature invoices (jiti descriptor extraction on installed deps)");
  const generate = run(
    "orion g feature",
    process.execPath,
    [
      bin,
      "g",
      "feature",
      "invoices",
      "--fields",
      "title:text,amountCents:integer,status:enum(open|paid)",
      "--json",
    ],
    { cwd: appDir },
  );
  must(generate.ok, "orion g feature failed", generate.stderr.slice(-4000));
  const genEnvelope = JSON.parse(generate.stdout);
  must(genEnvelope.ok === true, "g feature envelope must be ok:true");
  must(
    genEnvelope.data.files.some((file) => file.includes("features/invoices/dal.ts")),
    "invoices DAL must be generated",
  );
  must(
    genEnvelope.data.sync.tools.some((tool) => tool.includes("invoice")),
    "invoices MCP tools must be pinned",
  );

  step("7. orion ui card spotlight (design tokens merged)");
  const uiCard = run(
    "orion ui card",
    process.execPath,
    [
      bin,
      "ui",
      "card",
      "spotlight",
      "--preset",
      "apple-editorial",
      "--gradient",
      "warm-glass",
      "--json",
      "--overwrite",
    ],
    { cwd: appDir },
  );
  must(uiCard.ok, "orion ui card failed", uiCard.stderr.slice(-4000));
  const uiEnvelope = JSON.parse(uiCard.stdout);
  must(uiEnvelope.ok === true, "ui card envelope must be ok:true");
  must(uiEnvelope.data.tokens.length > 0, "ui card must merge CSS tokens");

  step("8. orion sync --json && orion doctor --json");
  const sync = run("orion sync", process.execPath, [bin, "sync", "--json"], { cwd: appDir });
  must(sync.ok, "orion sync failed", sync.stderr.slice(-4000));
  const syncEnvelope = JSON.parse(sync.stdout);
  must(syncEnvelope.ok === true, "sync envelope must be ok:true");
  must(syncEnvelope.data.features.includes("invoices"), "sync must discover the invoices feature");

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
  const lockfile = JSON.parse(readFileSync(join(appDir, ".orion", "mcp-lock.json"), "utf8"));
  must(
    Object.keys(lockfile).some((tool) => tool.includes("invoice")),
    "mcp-lock.json must pin invoices tools",
  );

  // ── 8.5. orion check on the scaffolded app (0 security violations) ──
  step("8.5. orion check (static rules + dep audit + MCP lock on the fresh app)");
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

  // ── 9. The scaffolded app must build and pass its own tests ─────────
  step("9. pnpm typecheck && pnpm build && pnpm test (scaffolded app)");
  must(
    run("app typecheck", "pnpm", ["typecheck"], { cwd: appDir }).ok,
    "scaffolded app typecheck failed",
  );
  must(run("app build", "pnpm", ["build"], { cwd: appDir }).ok, "scaffolded app next build failed");
  const test = run("app test", "pnpm", ["test"], { cwd: appDir });
  must(test.ok, "scaffolded app vitest suite failed", test.stderr.slice(-4000));

  // ── 10. Eject: zero lock-in proof ───────────────────────────────────
  step("10. orion eject --yes --json, then typecheck && build again");
  const eject = run("orion eject", process.execPath, [bin, "eject", "--yes", "--json"], {
    cwd: appDir,
  });
  must(eject.ok, "orion eject failed", eject.stderr.slice(-4000));
  const ejectEnvelope = JSON.parse(eject.stdout);
  must(ejectEnvelope.ok === true, "eject envelope must be ok:true");
  must(ejectEnvelope.data.rewrittenImports > 0, "eject must rewrite project imports");
  must(existsSync(join(appDir, "src", "lib", "orion", "client.ts")), "ejected helpers must exist");
  const ejectedPackage = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const orionDeps = Object.keys({
    ...ejectedPackage.dependencies,
    ...ejectedPackage.devDependencies,
  }).filter((name) => name.startsWith("@orionstack/"));
  must(
    orionDeps.length === 0,
    "eject must remove every @orionstack/* dependency",
    JSON.stringify(orionDeps),
  );
  must(
    run("ejected typecheck", "pnpm", ["typecheck"], { cwd: appDir }).ok,
    "ejected app typecheck failed",
  );
  must(
    run("ejected build", "pnpm", ["build"], { cwd: appDir }).ok,
    "ejected app next build failed",
  );

  cleanup();
  console.log(
    `\n✔ SMOKE PASS — full create → generate → ui → sync → build → eject cycle in ${Math.round((Date.now() - startedAt) / 1000)}s`,
  );
}

try {
  main();
} catch (error) {
  console.error("\n✗ SMOKE CRASH:", error);
  cleanup();
  process.exit(1);
}
