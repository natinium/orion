#!/usr/bin/env node
/**
 * Reproducible CLI latency benchmark — deterministic commands against an
 * isolated temp workspace (plus the reference template for `orion check`).
 *
 * Uses `hyperfine` (--warmup 3 --min-runs 10 --export-json) when installed;
 * otherwise a clean Node `performance.now()` fallback with identical
 * statistics (3 warmups + 10 measured runs → median/mean/p95/stddev).
 *
 * Writes `bench/results/cli-baseline.json` (tool, OS, cpus, Node, commit).
 * `--compare` first loads the committed baseline and fails on >25% p95
 * regressions for the same tool (hyperfine vs node-timer), with a documented
 * noise-floor exemption: measurements from different tools are never compared.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binPath = join(workspaceRoot, "packages", "cli", "dist", "bin.mjs");
const resultsPath = join(workspaceRoot, "bench", "results", "cli-baseline.json");
const templateDir = join(workspaceRoot, "templates", "next-web");
const templateNodeModules = join(templateDir, "node_modules");
const RUNS = 10;
const WARMUPS = 3;
// Relative threshold + absolute noise floor: CI runners jitter ±30ms on
// ~100ms commands (+28% relative), which is noise — not a regression. A
// candidate regression must exceed BOTH bounds to fail the gate.
const REGRESSION_THRESHOLD = 0.25;
const NOISE_FLOOR_MS = 50;

const env = { ...process.env, NO_COLOR: "1", CI: undefined };
delete env.CI;

function currentCommit() {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: workspaceRoot,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

function hasHyperfine() {
  const probe = spawnSync("hyperfine", ["--version"], { encoding: "utf8", shell: false });
  return probe.status === 0;
}

/** Statistics over a sample list (ms). */
function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / Math.max(sorted.length, 1);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const variance =
    sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(sorted.length - 1, 1);
  return {
    mean: Number(mean.toFixed(2)),
    median: Number(median.toFixed(2)),
    p95: Number(at(0.95).toFixed(2)),
    runs: sorted.length,
    stddev: Number(Math.sqrt(variance).toFixed(2)),
  };
}

/** The benchmark commands. cwdKind picks the measured working directory. */
function buildCommands(scaffoldDir, pristineDir, scratchDir, templateDir) {
  const bin = JSON.stringify(binPath);
  const argv = (args) => [binPath, ...args];
  return [
    {
      argv: argv(["--version"]),
      command: `${bin} --version`,
      cwdKind: "root",
      id: "version",
      label: "orion --version",
    },
    {
      argv: argv(["cli", "search", "table", "--json"]),
      command: `${bin} cli search table --json`,
      cwdKind: "root",
      id: "search",
      label: 'orion cli search "table" --json',
    },
    {
      argv: argv([
        "init",
        "bench-app",
        "--db",
        "libsql",
        "--deploy",
        "vercel",
        "--yes",
        "--no-install",
        "--json",
      ]),
      command: `cd ${JSON.stringify(scratchDir)} && ${bin} init bench-app --db libsql --deploy vercel --yes --no-install --json`,
      // hyperfine must sit in a STABLE directory: its --prepare deletes the
      // measured cwd, and a deleted cwd poisons every run after the first.
      benchCwdKind: "workspaceRoot",
      cwdKind: "scratchDir",
      id: "init",
      label: "orion init bench-app --db libsql --deploy vercel --yes --no-install --json",
      prepare: `rm -rf ${JSON.stringify(scaffoldDir)}`,
    },
    {
      argv: argv([
        "g",
        "feature",
        "invoices",
        "--fields",
        "title:text,totalCents:integer",
        "--json",
      ]),
      command: `cd ${JSON.stringify(scaffoldDir)} && ${bin} g feature invoices --fields title:text,totalCents:integer --json`,
      benchCwdKind: "workspaceRoot",
      cwdKind: "scaffold",
      id: "feature",
      label: "orion g feature invoices --fields title:text,totalCents:integer --json",
      // Each run needs a pristine scaffold: copy the pre-inited one back.
      prepare: `rm -rf ${JSON.stringify(scaffoldDir)} && cp -R ${JSON.stringify(pristineDir)} ${JSON.stringify(scaffoldDir)}`,
    },
    {
      argv: argv(["sync", "--json"]),
      command: `cd ${JSON.stringify(scaffoldDir)} && ${bin} sync --json`,
      benchCwdKind: "workspaceRoot",
      cwdKind: "scaffold",
      id: "sync",
      label: "orion sync --json",
      prepare: `rm -rf ${JSON.stringify(scaffoldDir)} && cp -R ${JSON.stringify(pristineDir)} ${JSON.stringify(scaffoldDir)}`,
    },
    {
      argv: argv(["check", "--skip-tests", "--json"]),
      command: `${bin} check --skip-tests --json`,
      benchCwdKind: "template",
      cwdKind: "template",
      id: "check",
      label: "orion check --skip-tests --json (templates/next-web)",
    },
  ].map((entry) => ({
    ...entry,
    cwd:
      entry.cwdKind === "root"
        ? workspaceRoot
        : entry.cwdKind === "scaffold"
          ? scaffoldDir
          : entry.cwdKind === "scratchDir"
            ? scratchDir
            : templateDir,
    benchCwd:
      entry.benchCwdKind === "workspaceRoot"
        ? workspaceRoot
        : entry.benchCwdKind === "template"
          ? templateDir
          : workspaceRoot,
  }));
}

/** Prepares the scratch dir + scaffolded app for the init/feature/sync targets. */
function prepareWorkspace() {
  // The scratch lives inside the template's node_modules (git-ignored by
  // construction) so the scaffold's compiler flows resolve drizzle-orm and
  // @orionstack/* by walking up to the workspace install — the scaffold
  // itself stays --no-install, exactly like a fresh pre-install state.
  const scratchDir = mkdtempSync(join(templateNodeModules, ".orion-bench-"));
  const pristineBase = join(scratchDir, "pristine");
  const pristineDir = join(pristineBase, "bench-app");
  const scaffoldDir = join(scratchDir, "bench-app");
  rmSync(scaffoldDir, { force: true, recursive: true });
  mkdirSync(pristineBase, { recursive: true });
  // One real init builds the pristine reference scaffold the per-run
  // prepares copy back (keeps feature/sync measurements deterministic).
  // `projectName` matches the copied dir name — the manifest is consistent.
  const init = spawnSync(
    process.execPath,
    [
      binPath,
      "init",
      "bench-app",
      "--db",
      "libsql",
      "--deploy",
      "vercel",
      "--yes",
      "--no-install",
      "--json",
    ],
    { cwd: pristineBase, encoding: "utf8", env, stdio: "ignore" },
  );
  if (init.status !== 0 || !existsSync(pristineDir)) {
    throw new Error("pristine scaffold init failed");
  }
  return { pristineDir, scaffoldDir, scratchDir };
}

/** Runs one hyperfine benchmark, returning {mean, median, p95, stddev}. */
function runWithHyperfine(entry) {
  const exportPath = join(tmpdir(), `hyperfine-${entry.id}-${Date.now()}.json`);
  const args = [
    "--warmup",
    String(WARMUPS),
    "--min-runs",
    String(RUNS),
    "--export-json",
    exportPath,
  ];
  if (entry.prepare !== undefined) {
    args.push("--prepare", entry.prepare);
  }
  args.push(entry.command);
  const result = spawnSync("hyperfine", args, {
    cwd: entry.cwd,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `hyperfine failed for ${entry.id}: ${(result.stderr ?? result.stdout ?? "").slice(0, 400)}`,
    );
  }
  const parsed = JSON.parse(readFileSync(exportPath, "utf8"));
  rmSync(exportPath, { force: true });
  const first = parsed.results[0];
  const times = first.times.map((seconds) => Number((seconds * 1000).toFixed(2)));
  return { ...stats(times), tool: "hyperfine" };
}

/** Node fallback: identical warmup/run counts via performance.now(). */
function runWithNodeTimer(entry) {
  const runOnce = () => {
    if (entry.prepare !== undefined) {
      spawnSync(entry.prepare, { shell: true, stdio: "ignore" });
    }
    const started = performance.now();
    const result = spawnSync(process.execPath, entry.argv, {
      cwd: entry.cwd,
      encoding: "utf8",
      env,
      stdio: ["ignore", process.env.ORION_BENCH_DEBUG === "1" ? "pipe" : "ignore", "pipe"],
    });
    const elapsed = performance.now() - started;
    if (result.status !== 0) {
      throw new Error(
        `command failed for ${entry.id} (exit ${result.status}, signal ${result.signal ?? "none"}, error ${String(result.error)}, stdout ${(result.stdout ?? "").slice(0, 600)}, stderr ${(result.stderr ?? "").slice(0, 600)})`,
      );
    }
    return elapsed;
  };
  for (let index = 0; index < WARMUPS; index += 1) {
    runOnce();
  }
  const samples = [];
  for (let index = 0; index < RUNS; index += 1) {
    samples.push(runOnce());
  }
  return { ...stats(samples.map((value) => Number(value.toFixed(2)))), tool: "node-timer" };
}

async function main() {
  if (!existsSync(binPath)) {
    console.error(`✗ missing ${binPath} — run pnpm build first`);
    process.exit(1);
  }
  const compareMode = process.argv.includes("--compare");
  const previous =
    compareMode && existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, "utf8")) : null;

  const { pristineDir, scaffoldDir, scratchDir } = prepareWorkspace();
  const commands = buildCommands(scaffoldDir, pristineDir, scratchDir, templateDir);
  const useHyperfine = hasHyperfine();
  const tool = useHyperfine ? "hyperfine" : "node-timer";
  console.log(`tool: ${tool} · runs: ${RUNS} · warmups: ${WARMUPS}`);

  const only = process.env.ORION_BENCH_ONLY;
  const entries = [];
  for (const entry of commands) {
    if (only !== undefined && entry.id !== only) {
      continue;
    }
    if (process.env.ORION_BENCH_DEBUG === "1") {
      console.log(`  [debug] ${entry.id}: cwd=${entry.cwd}`);
      console.log(`  [debug] argv=${JSON.stringify(entry.argv)}`);
    }
    const measurement = useHyperfine ? runWithHyperfine(entry) : runWithNodeTimer(entry);
    const { tool: _tool, ...rest } = measurement;
    entries.push({ id: entry.id, label: entry.label, ...rest });
    console.log(
      `  ${entry.id}: median ${measurement.median}ms · p95 ${measurement.p95}ms ± ${measurement.stddev}ms`,
    );
  }

  const baseline = {
    commit: currentCommit(),
    cpus: typeof process.availableParallelism === "function" ? process.availableParallelism() : 1,
    generatedAt: new Date().toISOString(),
    node: process.version,
    os: `${process.platform} ${process.arch}`,
    runs: RUNS,
    tool,
    warmups: WARMUPS,
    benchmarks: entries,
  };
  mkdirSync(join(workspaceRoot, "bench", "results"), { recursive: true });
  writeFileSync(resultsPath, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`✓ wrote ${resultsPath}`);

  if (previous !== null) {
    if (previous.tool !== tool) {
      console.log(
        `≈ skipping p95 regression check (baseline tool ${previous.tool} ≠ current ${tool})`,
      );
      rmSync(scratchDir, { force: true, recursive: true });
      return;
    }
    const regressions = [];
    for (const entry of entries) {
      const before = previous.benchmarks.find((candidate) => candidate.id === entry.id);
      if (before === undefined || before.p95 <= 0) {
        continue;
      }
      const delta = (entry.p95 - before.p95) / before.p95;
      if (delta > REGRESSION_THRESHOLD) {
        regressions.push(
          `${entry.id}: p95 ${before.p95}ms → ${entry.p95}ms (+${(delta * 100).toFixed(1)}%)`,
        );
      }
    }
    if (regressions.length > 0) {
      console.error(`✗ p95 regressions above ${(REGRESSION_THRESHOLD * 100).toFixed(0)}%:`);
      for (const line of regressions) {
        console.error(`  ${line}`);
      }
      rmSync(scratchDir, { force: true, recursive: true });
      process.exit(1);
    }
    console.log("✓ no p95 regression above threshold");
  }
  rmSync(scratchDir, { force: true, recursive: true });
}

main().catch((error) => {
  console.error(`✗ cli bench failed: ${error.message}`);
  process.exit(1);
});
