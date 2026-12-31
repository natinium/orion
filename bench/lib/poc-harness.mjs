/**
 * Shared harness for the Task 10C live POC benchmarks.
 *
 * HARD RULES (Task 10C spec §0):
 * - Every recorded number comes from REAL live `gemini-decision-2` /
 *   `gemini-3.5-flash` calls. There is NO mock path in these scripts; the
 *   only offline contract fixture (`scripts/mock-google-contract.mjs`) is
 *   for plumbing validation with `--out /tmp/...` and its output must NEVER
 *   be committed under `bench/results/`.
 * - The API key is read from the environment (`GEMINI_API_KEY` |
 *   `GOOGLE_GENERATIVE_AI_API_KEY`) and is never printed, logged, or
 *   written anywhere.
 * - Results envelopes carry model IDs and telemetry only — never secrets.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

/**
 * Absolute repo root, derived from this module's own URL so every bench
 * script works from any cwd (repo checkout, GitHub Actions, packed tarball).
 * `bench/lib/` → `bench/` → repo root.
 */
export const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Results directory for every benchmark envelope (created on demand). */
export const RESULTS_DIR = join(WORKSPACE_ROOT, "bench", "results");

/** Built CLI entry used by the benchmarks (built via `pnpm build`). */
export const CLI_BIN = join(WORKSPACE_ROOT, "packages", "cli", "dist", "bin.mjs");

/** Paid-tier reference price per 1M input tokens (Free Tier bills $0.00). */
const PAID_INPUT_PRICE_PER_MTOK = 0.1;

/** Polite spacing between live API calls (ms) — stays far under 200 RPM. */
const CALL_PACING_MS = Number(process.env.ORION_BENCH_PACING_MS ?? 1500);

const KEEP = process.env.ORION_BENCH_KEEP === "1";

/** Fails fast (exit 3) when no live key is present in the environment. */
export function requireLiveKey() {
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "";
  if (key.trim() === "") {
    console.error(
      "✗ No live key found. Set GEMINI_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) in the environment.\n" +
        "  The Task 10C benchmarks are strictly live — zero mocks, zero offline fallbacks.",
    );
    process.exit(3);
  }
  return key.length; // length only — never the key bytes
}

/** Runs a command synchronously, capturing stdout/stderr and duration. */
export function run(label, command, args, options = {}) {
  const startedAt = performance.now();
  const result = spawnSync(command, args, {
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const ok = result.status === 0;
  if (!ok && options.quiet !== true) {
    console.error(`  ✗ ${label} failed (exit ${result.status}, ${durationMs}ms)`);
    console.error(`    stdout: ${result.stdout?.slice(-1500) ?? ""}`);
    console.error(`    stderr: ${result.stderr?.slice(-1500) ?? ""}`);
  }
  return {
    label,
    ok,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
    durationMs,
  };
}

/** p50 / p95 / mean over a sample list. */

/**
 * Task 11J STEP 3 — compile@1 against the POST-11C/11I step schema:
 * `steps[0]` carries `compileOk`/`lintOk`/`tscOk` booleans (the retired
 * pre-11C shape was `steps[0].compile.ok`, which crashed the bench with
 * `TypeError: Cannot read properties of undefined (reading 'ok')`).
 * Undefined-safe: no steps or a missing field simply means false.
 */
export function deriveCompileAt1(steps) {
  const first = steps?.[0];
  return (
    first !== undefined && first.compileOk === true && first.lintOk === true && first.tscOk === true
  );
}

/**
 * Task 11J STEP 3 — deterministic wall-clock sum: every term that is not a
 * finite number (failed build → `buildMs` undefined, gates failed →
 * `e2eMs` undefined) counts as 0, so `wallClockMs` is NEVER NaN.
 */
export function sumWallClockMs(...parts) {
  return parts.reduce(
    (total, part) => total + (typeof part === "number" && Number.isFinite(part) ? part : 0),
    0,
  );
}

export function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / Math.max(sorted.length, 1);
  return {
    p50Ms: Math.round(at(0.5)),
    p95Ms: Math.round(at(0.95)),
    meanMs: Math.round(mean),
    n: sorted.length,
  };
}

/**
 * Aggregates loop-step telemetry into honest per-build totals. Counts
 * EVERY decision call (pass1 + pass2 + completion) — never undercounts.
 */
export function aggregateSteps(steps) {
  let decisionCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let latencyMs = 0;
  let minConfidence;
  let retries = 0;
  const confidences = [];
  for (const step of steps) {
    for (const call of [step.pass1, step.pass2, step.completion]) {
      if (call === undefined) continue;
      decisionCalls += 1;
      inputTokens += call.inputTokens ?? 0;
      outputTokens += call.outputTokens ?? 0;
      latencyMs += call.latencyMs ?? 0;
      retries += call.retries ?? 0;
      if (typeof call.minConfidence === "number") {
        confidences.push(call.minConfidence);
      }
    }
  }
  if (confidences.length > 0) {
    minConfidence = Math.min(...confidences);
  }
  return {
    decisionCalls,
    inputTokens,
    outputTokens,
    latencyMs,
    minConfidence,
    retries,
    estPaidCostUsd: Number(((inputTokens / 1_000_000) * PAID_INPUT_PRICE_PER_MTOK).toFixed(6)),
  };
}

/** Sleeps politely between live calls. */
export function pace(ms = CALL_PACING_MS) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** Creates a clean temp workspace OUTSIDE the monorepo. */
export function tempRoot(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Cleans temp dirs unless ORION_BENCH_KEEP=1. */
export function cleanupDirs(dirs) {
  if (KEEP) {
    console.log(`ORION_BENCH_KEEP=1 — dirs kept:\n${dirs.join("\n")}`);
    return;
  }
  for (const dir of dirs) {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** Runner metadata stamped into every results envelope. */
export function runnerMeta(extra = {}) {
  let commit = "unknown";
  const git = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: WORKSPACE_ROOT,
    encoding: "utf8",
  });
  if (git.status === 0) commit = git.stdout.trim();
  return {
    date: new Date().toISOString(),
    runner: {
      os: `${process.platform}`,
      node: process.versions.node,
      cpus: Number(process.env.ORION_BENCH_CPUS ?? 0) || undefined,
      commit,
    },
    ...extra,
  };
}

/** Writes a results envelope; returns the absolute path. */
export function writeResults(fileName, data) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const path = join(RESULTS_DIR, fileName);
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return path;
}

/** Optional base-URL override (offline plumbing validation ONLY). */
export function benchBaseUrl() {
  return process.env.ORION_BENCH_BASE_URL ?? undefined;
}

/** Builds the CLI env for a keyed build (key rides the process env only). */
export function benchEnv(extra = {}) {
  const base = benchBaseUrl();
  return {
    ...process.env,
    NO_COLOR: "1",
    ...(base === undefined ? {} : { ORION_GOOGLE_BASE_URL: base }),
    ...extra,
  };
}

/** Lists installed shadcn ui components in a generated app. */
export function installedShadcnComponents(appDir) {
  const uiDir = join(appDir, "src", "components", "ui");
  if (!existsSync(uiDir)) return [];
  return readdirSync(uiDir)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.replace(/\.tsx$/, ""))
    .sort();
}

/**
 * Boots the built app with `next start` in its own process group, waits for
 * HTTP readiness, and returns { child, port, url }. Caller MUST stopTree().
 */
export async function bootProductionServer(appDir, port) {
  const child = spawn(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", "next", "start", "--port", String(port), "--hostname", "127.0.0.1"],
    { cwd: appDir, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" },
  );
  const url = `http://127.0.0.1:${port}`;
  const startedAt = Date.now();
  let lastError = "";
  for (;;) {
    if (Date.now() - startedAt > 90_000) {
      stopTree(child);
      throw new Error(
        `next start did not become ready on ${url} within 90s${lastError === "" ? "" : ` — ${lastError}`}`,
      );
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.status < 500) {
        return { child, port, url };
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
  }
}

/** Kills a spawned process tree cross-OS (idempotent). */
export function stopTree(child) {
  if (child === undefined || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  } catch {
    /* already gone */
  }
  // Give the tree a moment, then force-kill the group.
  setTimeout(() => {
    try {
      if (process.platform !== "win32" && child.pid !== undefined) {
        process.kill(-child.pid, "SIGKILL");
      } else {
        child.kill("SIGKILL");
      }
    } catch {
      /* already gone */
    }
  }, 1500).unref?.();
}

const ESCAPE_RE = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Reads a shadcn checkbox/toggle state from a locator. */
async function readCheckedState(locator) {
  const tag = (await locator.evaluate((el) => el.tagName.toLowerCase())) ?? "";
  if (tag === "input") {
    return (await locator.getAttribute("aria-checked")) ?? String(await locator.isChecked());
  }
  return (
    (await locator.getAttribute("aria-checked")) ??
    (await locator.getAttribute("data-state")) ??
    "unknown"
  );
}

/**
 * Real-Chromium E2E verification of one generated app (Task 10C STEP 2.3):
 * HTTP 200, zero console/page errors, zero `__next_error__`, live DOM
 * interactions (add item, toggle, tabs, search), then a WCAG axe audit.
 */
export async function verifyAppE2e({ url, spec, expectTabs = false, expectSearch = false }) {
  const { chromium } = await import("playwright");
  const { AxeBuilder } = await import("@axe-core/playwright");
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text().slice(0, 300));
    });
    page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 300)));
    page.on("requestfailed", (request) => failedRequests.push(request.url().slice(0, 200)));

    const response = await page.goto(url, { waitUntil: "load", timeout: 45_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    const httpOk = Boolean(response) && response.status() === 200;
    const html = await page.content();
    const hasNextErrorMarker =
      html.includes("__next_error__") || html.includes("NEXT_HTTP_ERROR_FALLBACK");

    const interactions = {};
    const addText = "Buy oat milk";
    const input = page.getByPlaceholder(new RegExp(ESCAPE_RE(spec.inputPlaceholder), "i")).first();
    if ((await input.count()) > 0) {
      await input.fill(addText);
      interactions.filledInput = true;
      const submit = page
        .getByRole("button", { name: new RegExp(ESCAPE_RE(spec.submitLabel), "i") })
        .first();
      if ((await submit.count()) > 0) {
        await submit.click();
        interactions.clickedSubmit = true;
      } else {
        await input.press("Enter");
        interactions.pressedEnter = true;
      }
      try {
        await page.getByText(addText).first().waitFor({ state: "visible", timeout: 8000 });
        interactions.itemRendered = true;
      } catch {
        interactions.itemRendered = false;
      }

      const toggle = page.locator('[role="checkbox"], input[type="checkbox"]').first();
      if ((await toggle.count()) > 0) {
        try {
          const before = await readCheckedState(toggle);
          await toggle.click();
          const after = await readCheckedState(toggle);
          interactions.togglePresent = true;
          interactions.toggleChanged = before !== after;
        } catch {
          interactions.togglePresent = true;
          interactions.toggleChanged = false;
        }
      }
    } else {
      interactions.filledInput = false;
      interactions.note = "no primary input found by placeholder";
    }

    if (expectTabs) {
      const tabs = page.getByRole("tab");
      if ((await tabs.count()) >= 2) {
        await tabs.nth(1).click();
        interactions.tabSwitched = true;
        await page.waitForTimeout(400);
        interactions.tabCount = await tabs.count();
      }
    }
    if (expectSearch) {
      const search = page.getByPlaceholder(/search|filter/i).first();
      if ((await search.count()) > 0) {
        await search.fill(addText);
        interactions.searchFiltered = true;
        await page.waitForTimeout(300);
      }
    }

    const axeResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    // Task 10H STEP 2: violations carry their exact selector targets so the
    // bench failure diagnostics can print `nodes[].target` verbatim.
    const violations = axeResults.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.length,
      targets: violation.nodes.slice(0, 5).map((node) => node.target),
    }));
    const axeCritical = violations.filter((violation) => violation.impact === "critical").length;
    const axeSerious = violations.filter((violation) => violation.impact === "serious").length;

    const htmlClass = (await page.locator("html").getAttribute("class")) ?? "";
    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        radius: style.getPropertyValue("--radius").trim() || null,
        background: style.getPropertyValue("--background").trim() || null,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });

    await context.close();
    return {
      httpOk,
      status: response?.status() ?? 0,
      consoleErrors,
      pageErrors,
      failedRequests,
      hasNextErrorMarker,
      interactions,
      axe: { critical: axeCritical, serious: axeSerious, violations: violations.slice(0, 12) },
      fingerprint: { htmlClass, ...tokens },
    };
  } finally {
    await browser.close();
  }
}

/** Scans emitted TSX for inline hex color hacks + real shadcn usage. */
export function scanEmittedCode(appDir, files) {
  let inlineHexHacks = 0;
  let shadcnImports = 0;
  const offenders = [];
  for (const relativeFile of files) {
    const absolute = join(appDir, relativeFile);
    if (!existsSync(absolute)) continue;
    const content = readFileSync(absolute, "utf8");
    const hexMatches = content.match(/#[0-9a-fA-F]{6}\b/g) ?? [];
    if (hexMatches.length > 0) {
      inlineHexHacks += hexMatches.length;
      offenders.push({ file: relativeFile, hex: hexMatches.slice(0, 6) });
    }
    const shadcnMatches = content.match(/@\/components\/ui\//g) ?? [];
    shadcnImports += shadcnMatches.length;
  }
  return { inlineHexHacks, shadcnImports, offenders: offenders.slice(0, 8) };
}
