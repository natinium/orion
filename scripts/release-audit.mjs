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
 * 3. Proves bundle assets: compiler ships `dist/template-next-web`,
 *    adapters ships `dist/_meta/{options,schemas}.json`.
 * 4. Installs the packed tarballs into a clean project (workspace deps
 *    rewritten to `file:` links) and executes:
 *      - `orion --version`, `create-orion --version`
 *      - a real MCP `initialize` + `tools/list` stdio handshake against the
 *        packed `orion mcp` binary (stdout must be pure JSON-RPC).
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = [
  "core",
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
  must(
    existsSync(join(extracted.get("compiler"), "dist", "template-base", "package.json")),
    "compiler tarball bundles dist/template-base",
  );
  must(
    existsSync(join(extracted.get("compiler"), "dist", "template-base", "AGENTS.md")),
    "compiler tarball bundles the agent docs inside the template",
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

  // Real MCP stdio handshake against the packed binary.
  console.log("  running packed `orion mcp` stdio handshake…");
  const mcp = spawnSync(orionBin, ["mcp"], {
    cwd: installDir,
    encoding: "utf8",
    input: [
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "release-audit", version: "0.0.0" } } })}\n`,
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`,
    ].join(""),
    timeout: 60_000,
  });
  must(
    mcp.status === 0,
    "packed orion mcp exits cleanly after handshake",
    `exit ${mcp.status} stderr ${mcp.stderr?.slice(0, 200)}`,
  );
  const lines = (mcp.stdout ?? "")
    .trim()
    .split("\n")
    .filter((line) => line !== "");
  must(
    lines.length === 2,
    "mcp stdout carries exactly 2 JSON-RPC frames (no noise)",
    `${lines.length} frames`,
  );
  const initResponse = JSON.parse(lines[0]);
  must(
    initResponse.result?.serverInfo?.name === "orion",
    "MCP initialize returns serverInfo.name=orion",
  );
  const tools = JSON.parse(lines[1])
    .result.tools.map((tool) => tool.name)
    .sort();
  must(
    JSON.stringify(tools) ===
      JSON.stringify([
        "orion_check",
        "orion_inspect",
        "orion_schema_option",
        "orion_search_options",
      ]),
    "MCP tools/list exposes the 4 deterministic v3 tools",
    tools.join(", "),
  );

  rmSync(auditDir, { force: true, recursive: true });
  console.log(
    "\n✓ RELEASE AUDIT PASS — all 9 tarballs publish-ready (provenance on, zero leaks, packed binaries verified).",
  );
}

main().catch((error) => {
  console.error(`✗ release audit failed: ${error.message}`);
  process.exitCode = 1;
});
