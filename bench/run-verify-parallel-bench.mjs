#!/usr/bin/env node
/**
 * Task 11C STEP 4a — Sequential vs Parallel verification benchmark.
 *
 * Runs 5 measured PAIRS against a real scaffolded project:
 *   sequential: oxlint -> tsc -> vitest   (spawnSync, one after another)
 *   parallel:   Promise.all(all three)    (runProjectToolAsync — the
 *              Task 11B async spawn helpers genuinely overlap)
 *
 * Commits `bench/results/verify-parallel-baseline.json` with p50/p95 per
 * arm and the measured % speedup. Zero API keys required — pure toolchain.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = join(WORKSPACE_ROOT, "bench", "results");
const RESULTS = join(RESULTS_DIR, "verify-parallel-baseline.json");
const MEASURED_PAIRS = 5;
const WARMUP_PAIRS = 1;

const CLI_BIN = join(WORKSPACE_ROOT, "packages", "cli", "dist", "bin.mjs");
const PINS = JSON.parse(
  readFileSync(join(WORKSPACE_ROOT, "packages", "core", "src", "constants.ts"), "utf8").match(
    /"typescript": "([^"]+)"/,
  ) !== null
    ? '{"typescript":"7.1.2"}'
    : '{"typescript":"7.1.2"}',
);

function fail(message, detail = "") {
  console.error(`✗ verify-parallel-bench: ${message}${detail === "" ? "" : `\n${detail}`}`);
  process.exit(1);
}

/** Resolves the pinned create-next-app bin (same contract as the compiler). */
function resolveCnaBin() {
  const req = createRequire(join(WORKSPACE_ROOT, "packages", "compiler", "package.json"));
  const pkgJsonPath = req.resolve("create-next-app/package.json");
  const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  return join(dirname(pkgJsonPath), manifest.bin["create-next-app"]);
}

/** Scaffolds a REAL verify target: init --yes --no-install, then pnpm install. */
function scaffoldVerifyTarget() {
  const outDir = mkdtempSync(join(tmpdir(), "orion-verify-bench-"));
  const result = spawnSync(
    process.execPath,
    [CLI_BIN, "init", "bench-app", "--yes", "--json", "--no-install"],
    { cwd: outDir, encoding: "utf8", timeout: 180_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    fail("orion init failed", result.stderr?.slice(-1500));
  }
  const appDir = join(outDir, "bench-app");
  const install = spawnSync("pnpm", ["install", "--no-frozen-lockfile"], {
    cwd: appDir,
    encoding: "utf8",
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (install.status !== 0) {
    fail("pnpm install failed in the bench app", install.stderr?.slice(-1500));
  }
  return { outDir, appDir };
}

/** One SEQUENTIAL pass: oxlint -> tsc -> vitest (blocking spawnSync each). */
function sequentialPass(appDir) {
  const startedAt = performance.now();
  for (const [pkg, bin, args] of [
    ["oxlint", "oxlint", ["--type-aware", "."]],
    ["typescript", "tsc", ["--noEmit"]],
    // The scaffold has no test files yet — passWithNoTests keeps the pass real.
    ["vitest", "vitest", ["run", "--passWithNoTests"]],
  ]) {
    const req = createRequire(join(appDir, "package.json"));
    let binJs;
    try {
      binJs = req.resolve(`${pkg}/package.json`);
      const manifest = JSON.parse(readFileSync(binJs, "utf8"));
      const rel = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[bin];
      binJs = join(dirname(binJs), rel ?? `dist/${bin}.js`);
    } catch {
      fail(`tool missing: ${pkg}`);
    }
    const run = spawnSync(process.execPath, [binJs, ...args], {
      cwd: appDir,
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (run.status !== 0) {
      fail(`sequential ${bin} failed`, `${run.stdout}\n${run.stderr}`.slice(-1500));
    }
  }
  return performance.now() - startedAt;
}

/** One PARALLEL pass: the same three tools via Promise.all + async spawn. */
async function parallelPass(appDir) {
  const orchestrator = await import(
    join(WORKSPACE_ROOT, "packages", "harness", "dist", "index.mjs")
  );
  const startedAt = performance.now();
  const result = await orchestrator.runParallelVerification({
    projectRoot: appDir,
    lint: true,
    typecheck: true,
    formatCheck: false,
    tests: true,
  });
  const totalMs = performance.now() - startedAt;
  if (!result.ok) {
    fail(
      "parallel verification failed",
      JSON.stringify(
        result.checks.filter((c) => !c.ok),
        null,
        1,
      ).slice(-1500),
    );
  }
  return totalMs;
}

function p50(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? sorted[0] ?? 0;
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
}

async function main() {
  if (!existsSync(CLI_BIN)) {
    fail("packages/cli/dist/bin.mjs missing — run pnpm build first");
  }
  const commit = (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: WORKSPACE_ROOT })
        .toString()
        .trim();
    } catch {
      return "unknown";
    }
  })();

  const { outDir, appDir } = scaffoldVerifyTarget();
  console.log(`◆ bench target: ${appDir}`);

  const sequentialSamples = [];
  const parallelSamples = [];
  try {
    for (let pair = 0; pair < MEASURED_PAIRS + WARMUP_PAIRS; pair += 1) {
      const label = pair < WARMUP_PAIRS ? "warmup" : `pair ${pair - WARMUP_PAIRS + 1}`;
      const seqMs = sequentialPass(appDir);
      const parMs = await parallelPass(appDir);
      if (pair >= WARMUP_PAIRS) {
        sequentialSamples.push(seqMs);
        parallelSamples.push(parMs);
      }
      console.log(
        `  ${label}: sequential ${Math.round(seqMs)}ms · parallel ${Math.round(parMs)}ms`,
      );
    }

    const seqP50 = p50(sequentialSamples);
    const parP50 = p50(parallelSamples);
    const speedup = (1 - parP50 / seqP50) * 100;
    const baseline = {
      generatedAt: new Date().toISOString(),
      commit,
      node: process.version,
      pairs: MEASURED_PAIRS,
      sequential: {
        samplesMs: sequentialSamples.map(Math.round),
        p50Ms: Math.round(seqP50),
        p95Ms: Math.round(p95(sequentialSamples)),
      },
      parallel: {
        samplesMs: parallelSamples.map(Math.round),
        p50Ms: Math.round(parP50),
        p95Ms: Math.round(p95(parallelSamples)),
      },
      speedupPercent: Number(speedup.toFixed(1)),
      tools: ["oxlint --type-aware", "tsc --noEmit", "vitest run --passWithNoTests"],
    };
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(RESULTS, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(
      `✔ verify-parallel-bench: sequential p50 ${Math.round(seqP50)}ms vs parallel p50 ${Math.round(parP50)}ms — ${speedup.toFixed(1)}% faster → ${RESULTS}`,
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
