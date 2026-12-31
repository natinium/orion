#!/usr/bin/env node
/**
 * Release audit (`pnpm release:audit`) — the final v0.1.0 publish gate.
 *
 * 1. `pnpm pack` every publishable @orionstack/* package into a temp dir.
 * 2. Verifies EVERY tarball's package.json:
 *      - zero `workspace:*` specifiers survived packing;
 *      - zero lifecycle scripts (preinstall/install/postinstall);
 *      - `publishConfig.access` = public + `provenance` = true;
 *      - every `bin` and `exports` target physically exists in the tarball.
 * 3. Proves bundle assets: compiler ships `dist/overlays` (Task 10D),
 *    adapters ships `dist/_meta/{options,schemas}.json`.
 * 4. Installs the packed tarballs into a clean project (workspace deps
 *    rewritten to `file:` links) and executes:
 *      - `orion --version`, `create-orion --version`
 *      - packed `orion cli search "button variant" --json` (offline registry
 *        smoke — Task 10B retired the stdio MCP surface, CLI-first)
 *      - packed `orion key status --json` (BYOK keystore envelope, never
 *        leaking key bytes)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = [
  "recipes",
  "core",
  "graph",
  "exec",
  "next",
  "adapters",
  "compiler",
  "cli",
  "testing",
  "security",
  "ai",
  "harness",
];

function must(ok, label, detail = "") {
  if (!ok) {
    console.error(`\n✗ AUDIT FAIL: ${label}${detail === "" ? "" : `\n${detail}`}`);
    process.exitCode = 1;
    throw new Error(label);
  }
  console.log(`  ✓ ${label}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (exit ${result.status}): ${(result.stderr ?? result.stdout ?? "").slice(0, 400)}`,
    );
  }
  return result;
}

/** Extracts a tarball into dir and returns the extracted package root. */
function extractTarball(tarball, dir) {
  mkdirSync(dir, { recursive: true });
  run("tar", ["-xzf", tarball, "-C", dir]);
  return join(dir, "package");
}

async function main() {
  const auditDir = join(tmpdir(), `orion-release-audit-${Date.now()}`);
  mkdirSync(auditDir, { recursive: true });
  console.log(`audit dir: ${auditDir}`);

  // ── 1. Pack every publishable package ─────────────────────────────────
  const tarballNames = new Map();
  const tarballs = new Map();
  for (const name of PACKAGES) {
    const pkgDir = join(workspaceRoot, "packages", name);
    const result = run("pnpm", ["pack", "--pack-destination", auditDir], { cwd: pkgDir });
    const packedPath = result.stdout.trim().split("\n").at(-1).trim();
    const filename = packedPath.split("/").pop();
    const pkgName = `@orionstack/${name}`;
    tarballNames.set(pkgName, filename);
    tarballs.set(name, packedPath.startsWith("/") ? packedPath : join(auditDir, filename));
    console.log(`  packed ${pkgName} → ${filename}`);
  }

  // ── 2. Verify every tarball's manifest + files ────────────────────────
  const extracted = new Map();
  for (const name of PACKAGES) {
    const pkgName = `@orionstack/${name}`;
    const root = extractTarball(tarballs.get(name), join(auditDir, `extract-${name}`));
    extracted.set(name, root);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

    let workspaceLeaks = 0;
    for (const section of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const deps = manifest[section] ?? {};
      workspaceLeaks += Object.values(deps).filter((spec) =>
        String(spec).includes("workspace:"),
      ).length;
    }
    must(workspaceLeaks === 0, `${pkgName}: zero workspace:* leaks`);

    const scripts = manifest.scripts ?? {};
    const lifecycle = Object.keys(scripts).filter((key) =>
      ["preinstall", "install", "postinstall", "prepack", "postpack", "prepare"].includes(key),
    );
    must(lifecycle.length === 0, `${pkgName}: zero lifecycle scripts`, lifecycle.join(", "));

    // v3 pivot: the Ink TUI is gone — no packed package may carry it. Bare
    // `react` is only suspicious in the FORMER TUI hosts (harness/cli);
    // packages/next legitimately depends on react for the app-runtime
    // bindings (Phase 2 archive).
    const tuiHosts = ["harness", "cli"];
    const merged = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    const inkDeps = Object.keys(merged).filter(
      (name) =>
        name === "ink" || name.startsWith("ink-") || (name === "react" && tuiHosts.includes(name)),
    );
    must(inkDeps.length === 0, `${pkgName}: zero ink TUI dependencies`, inkDeps.join(", "));

    must(
      manifest.publishConfig?.access === "public" && manifest.publishConfig?.provenance === true,
      `${pkgName}: publishConfig access=public provenance=true`,
    );
    must(
      manifest.repository?.url?.includes("github.com/natinium/orion") === true,
      `${pkgName}: repository field`,
    );
    must(
      manifest.homepage?.includes("github.com/natinium/orion") === true,
      `${pkgName}: homepage field`,
    );
    must(manifest.license === "MIT", `${pkgName}: license MIT`);

    // bins + exports targets must physically exist.
    for (const binFile of Object.values(manifest.bin ?? {})) {
      must(existsSync(join(root, binFile)), `${pkgName}: bin ${binFile} exists`);
    }
    for (const entry of Object.values(manifest.exports ?? {})) {
      const targets = typeof entry === "string" ? [entry] : Object.values(entry);
      for (const target of targets) {
        if (typeof target === "string" && !target.endsWith("/")) {
          must(existsSync(join(root, target)), `${pkgName}: exports ${target} exists`);
        }
      }
    }
    must(existsSync(join(root, "README.md")), `${pkgName}: README.md ships`);
  }

  // ── 3. Bundle assets proof ─────────────────────────────────────────────
  // Task 11A: the built-in recipe library bundles inside @orionstack/recipes
  // (the compiler no longer ships any vendor overlays).
  must(
    existsSync(join(extracted.get("recipes"), "dist", "builtin-recipes", "shadcn", "recipe.json")),
    "recipes tarball bundles dist/builtin-recipes (incl. the shadcn recipe)",
  );
  must(
    existsSync(
      join(
        extracted.get("recipes"),
        "dist",
        "builtin-recipes",
        "orion-agent-docs",
        "assets",
        "SKILL.md",
      ),
    ),
    "recipes tarball bundles the orion-agent-docs skill assets",
  );
  must(
    !existsSync(join(extracted.get("compiler"), "dist", "overlays")),
    "compiler tarball ships ZERO overlays (Task 11A)",
  );
  must(
    existsSync(join(extracted.get("adapters"), "dist", "_meta", "options.json")),
    "adapters tarball ships dist/_meta/options.json",
  );
  must(
    existsSync(join(extracted.get("adapters"), "dist", "_meta", "schemas.json")),
    "adapters tarball ships dist/_meta/schemas.json",
  );
  must(existsSync(join(extracted.get("cli"), "dist", "bin.mjs")), "cli tarball ships dist/bin.mjs");
  must(
    existsSync(join(extracted.get("harness"), "dist", "index.mjs")),
    "harness tarball ships dist/index.mjs",
  );

  // ── 4. Install the packed tarballs + run the packed binaries ─────────
  // All 9 tarballs are root `file:` deps of the probe project; npm dedupes
  // the inter-graph by exact version (0.1.0) — the same trick the E2E smoke
  // uses, and it also proves every tarball installs standalone-clean.
  const installDir = join(auditDir, "install-probe");
  mkdirSync(installDir, { recursive: true });
  const deps = {};
  for (const name of PACKAGES) {
    deps[`@orionstack/${name}`] =
      `file:${relative(installDir, tarballs.get(name)).split("\\").join("/")}`;
  }
  writeFileSync(
    join(installDir, "package.json"),
    `${JSON.stringify({ name: "orion-release-audit", private: true, version: "0.1.0", dependencies: deps }, null, 2)}\n`,
  );
  console.log("  installing packed tarballs (npm)…");
  run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: installDir });

  const binDir = join(installDir, "node_modules", ".bin");
  must(
    existsSync(binDir) && readdirSync(binDir).includes("orion"),
    "packed install exposes the orion bin",
  );
  must(readdirSync(binDir).includes("create-orion"), "packed install exposes the create-orion bin");

  const orionBin = join(binDir, "orion");
  const version = run(orionBin, ["--version"], { cwd: installDir });
  must(version.stdout.trim() === "0.1.0", "packed orion --version prints 0.1.0", version.stdout);
  const createVersion = run(join(binDir, "create-orion"), ["--version"], { cwd: installDir });
  must(createVersion.stdout.trim() === "0.1.0", "packed create-orion --version prints 0.1.0");

  // CLI-first surface smoke against the packed binary (Task 10B: the stdio
  // MCP surface is retired; harnesses drive Orion through shell commands).
  console.log("  running packed `orion cli search` smoke…");
  const search = spawnSync(orionBin, ["cli", "search", "button variant", "--json"], {
    cwd: installDir,
    encoding: "utf8",
    timeout: 120_000,
  });
  must(
    search.status === 0,
    "packed orion cli search exits cleanly",
    `exit ${search.status} stderr ${search.stderr?.slice(0, 200)}`,
  );
  const searchEnvelope = JSON.parse(search.stdout);
  must(searchEnvelope.ok === true, "packed cli search envelope ok:true");
  must(
    searchEnvelope.data.totalOptions > 0,
    "offline registry reflects options without installed libraries",
    `totalOptions ${searchEnvelope.data.totalOptions}`,
  );
  const hitKeys = searchEnvelope.data.hits.map((hit) => hit.key);
  must(
    hitKeys.includes("shadcn__button_variant"),
    "shadcn__button_variant ranked in hits",
    hitKeys.join(", "),
  );

  // Task 11C-Fix STEP 3 — PACKED RECIPE RESOLUTION AUDIT: the Antigravity
  // Windows failure (resolved `\C:\...\node_modules\recipes`) passed Linux
  // CI because nothing ran `orion recipe list` from the ISOLATED packed
  // install. This probe runs the packed binary in the temp global install
  // and asserts the builtin-recipes directory resolves through the nested
  // `@orionstack/recipes` package.
  console.log("  running packed `orion recipe list` smoke…");
  const recipeList = spawnSync(orionBin, ["recipe", "list", "--json"], {
    cwd: installDir,
    encoding: "utf8",
    timeout: 120_000,
  });
  must(
    recipeList.status === 0,
    "packed orion recipe list exits cleanly",
    recipeList.stderr?.slice(-400),
  );
  const recipeEnvelope = JSON.parse(recipeList.stdout);
  must(recipeEnvelope.ok === true, "packed recipe list envelope ok:true");
  const recipeIds = recipeEnvelope.data.recipes.map((entry) => entry.id);
  for (const id of ["nextjs-app", "shadcn", "oxc-quality", "vitest", "orion-agent-docs"]) {
    must(
      recipeIds.includes(id),
      `packed recipe list resolves builtin "${id}"`,
      recipeIds.join(", "),
    );
  }

  // Task 11C-Fix STEP 3 — PACKED CATALOG RESOLUTION AUDIT: the shadcn
  // catalog snapshot must resolve inside the packed global install too.
  console.log("  running packed `orion cli search calendar` smoke…");
  // --limit 12: the 10 core anchors always fill the narrowed set, so
  // `calendar` (9th anchor) needs a limit above the default 5.
  const calendarSearch = spawnSync(
    orionBin,
    ["cli", "search", "calendar", "--json", "--limit", "12"],
    {
      cwd: installDir,
      encoding: "utf8",
      timeout: 120_000,
    },
  );
  must(
    calendarSearch.status === 0,
    "packed orion cli search (calendar) exits cleanly",
    calendarSearch.stderr?.slice(-400),
  );
  const calendarEnvelope = JSON.parse(calendarSearch.stdout);
  must(calendarEnvelope.ok === true, "packed calendar search envelope ok:true");
  const calendarKeys = calendarEnvelope.data.hits.map((hit) => hit.key);
  must(
    calendarKeys.some((key) => key.includes("calendar")),
    "calendar option resolved from the packed snapshot",
    calendarKeys.join(", "),
  );

  console.log("  running packed `orion key status --json` smoke…");
  const keyStatus = spawnSync(orionBin, ["key", "status", "--json"], {
    cwd: installDir,
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: installDir,
      APPDATA: undefined,
      GOOGLE_GENERATIVE_AI_API_KEY: "",
      GEMINI_API_KEY: "",
    },
    timeout: 60_000,
  });
  must(
    keyStatus.status === 0,
    "packed orion key status exits cleanly",
    `exit ${keyStatus.status} stderr ${keyStatus.stderr?.slice(0, 200)}`,
  );
  const keyEnvelope = JSON.parse(keyStatus.stdout);
  must(
    keyEnvelope.ok === true && keyEnvelope.data.provider === "google",
    "key status envelope reports provider=google",
  );
  must(
    keyEnvelope.data.configured === false && keyEnvelope.data.source === "none",
    "audit probe reports the unkeyed state",
    JSON.stringify(keyEnvelope.data),
  );
  must(!JSON.stringify(keyEnvelope).includes("sk-"), "key status never emits raw key bytes");

  rmSync(auditDir, { force: true, recursive: true });
  console.log(
    `\n✓ RELEASE AUDIT PASS — all ${PACKAGES.length} tarballs publish-ready (provenance on, zero leaks, packed binaries verified).`,
  );
}

main().catch((error) => {
  console.error(`✗ release audit failed: ${error.message}`);
  process.exitCode = 1;
});
