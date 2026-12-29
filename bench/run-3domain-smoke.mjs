#!/usr/bin/env node
/**
 * Task 11C STEP 4b — 3-DOMAIN live smoke: Todo (Path A), Hotel Booking
 * (Path A/B), and Drag-and-Drop Kanban (Path B slot handoff).
 *
 * STRICTLY LIVE: requires GEMINI_API_KEY; zero mocks. Wired optionally into
 * `poc-live-bench.yml` via workflow_dispatch (`domains: 3`). Results →
 * bench/results/poc-3domain.json.
 *
 * For each domain the script scaffolds a clean app from the packed CLI,
 * runs `orion build` through the Task 11C orchestrator (narrowed catalog +
 * attribute grammar + Path A/B switch), then verifies compile gates and
 * records mode / slotContract / selected components.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { CLI_BIN, RESULTS_DIR, requireLiveKey, run as harnessRun } from "./lib/poc-harness.mjs";

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const RESULTS = join(RESULTS_DIR, "poc-3domain.json");

const DOMAINS = [
  {
    id: "todo-path-a",
    prompt:
      "A minimal todo checklist app with priority badges, status filter tabs (All, Active, Done), task toggles, and a stats bar",
    spec: {
      appTitle: "Tasks",
      entityName: "todo",
      heading: "Tasks",
      inputPlaceholder: "Add a task...",
      submitLabel: "Add",
      emptyStateText: "No tasks yet.",
      fields: [
        { name: "title", label: "Title", kind: "text" },
        {
          name: "priority",
          label: "Priority",
          kind: "enum",
          enumValues: ["low", "medium", "high"],
        },
        { name: "done", label: "Done", kind: "boolean" },
      ],
      filterLabels: ["All", "Active", "Done"],
    },
    expect: { path: "path_a", components: ["checkbox", "badge", "tabs"] },
  },
  {
    id: "hotel-booking",
    prompt:
      "A hotel room booking tracker with a reservation date calendar, room status badges, and booking detail dialogs",
    spec: {
      appTitle: "Bookings",
      entityName: "booking",
      heading: "Reservations",
      inputPlaceholder: "Guest name...",
      submitLabel: "Book",
      emptyStateText: "No reservations yet.",
      fields: [
        { name: "guest", label: "Guest", kind: "text" },
        { name: "room", label: "Room", kind: "enum", enumValues: ["single", "double", "suite"] },
        { name: "nights", label: "Nights", kind: "text" },
      ],
      filterLabels: ["All", "Upcoming", "Completed"],
    },
    expect: { path: "path_a_or_b", components: ["calendar", "badge", "dialog"] },
  },
  {
    id: "kanban-path-b",
    prompt:
      "An interactive drag-and-drop kanban board with custom drop physics, animated card dragging, columns with per-column scroll, and inline editable titles",
    spec: {
      appTitle: "Board",
      entityName: "kanban",
      heading: "Kanban Board",
      inputPlaceholder: "New card...",
      submitLabel: "Add card",
      emptyStateText: "No cards yet.",
      fields: [{ name: "title", label: "Title", kind: "text" }],
    },
    expect: { path: "path_b", components: ["card", "badge", "button"] },
  },
];

function fail(message, detail = "") {
  console.error(`✗ 3domain-smoke: ${message}${detail === "" ? "" : `\n${detail}`}`);
  process.exit(1);
}

function run(label, command, args, options = {}) {
  return harnessRun(label, command, args, options);
}

async function main() {
  requireLiveKey();
  if (!existsSync(CLI_BIN)) {
    fail("packages/cli/dist/bin.mjs missing — run pnpm build first");
  }

  const commit = (() => {
    try {
      return spawnSync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: WORKSPACE_ROOT,
        encoding: "utf8",
      }).stdout.trim();
    } catch {
      return "unknown";
    }
  })();

  const results = [];
  const outDir = mkdtempSync(join(tmpdir(), "orion-3domain-"));
  try {
    for (const [index, domain] of DOMAINS.entries()) {
      console.log(`◆ ${domain.id} (spec mode, zero extract calls)`);
      const name = domain.id.replaceAll("-", "-");
      const init = run(
        `init ${domain.id}`,
        process.execPath,
        [CLI_BIN, "init", name, "--yes", "--json", "--no-install"],
        { cwd: outDir },
      );
      const initEnvelope = JSON.parse(init.stdout);
      if (initEnvelope.ok !== true) {
        fail(`init envelope not ok for ${domain.id}`, init.stdout.slice(0, 400));
      }

      // Write the spec file + install.
      const appDir = join(outDir, name);
      const specPath = join(appDir, "spec.json");
      writeFileSync(specPath, `${JSON.stringify(domain.spec, null, 2)}\n`);
      const install = run(`install ${domain.id}`, "pnpm", ["install", "--no-frozen-lockfile"], {
        cwd: appDir,
      });
      void install;

      // Task 11C build: the orchestrator routes through the attribute
      // grammar; the DecisionBatcher narrows the catalog per prompt.
      const build = run(
        `build ${domain.id}`,
        process.execPath,
        [CLI_BIN, "build", domain.prompt, "--spec", specPath, "--json", "--no-install", "--yes"],
        { cwd: appDir, timeoutMs: 600_000 },
      );
      const envelope = JSON.parse(build.stdout);
      const mode = envelope.data?.mode ?? envelope.data?.tree?.mode ?? "unknown";
      const slotContract = envelope.data?.slotContract;
      const selected = envelope.data?.decisions?.selectedShadcnComponents ?? [];
      const done = envelope.data?.done === true;

      // Structural assertions per domain.
      if (domain.expect.path === "path_b") {
        if (mode !== "path_b") {
          fail(
            `${domain.id}: expected Path B slot handoff, got ${mode}`,
            build.stdout.slice(0, 600),
          );
        }
        if (envelope.data?.awaitingMasterSlotFill !== true) {
          fail(`${domain.id}: Path B must report awaitingMasterSlotFill`);
        }
        if (slotContract === undefined || slotContract.slotFile === "") {
          fail(`${domain.id}: Path B must carry a slotContract`);
        }
      } else if (domain.expect.path === "path_a" && mode !== "path_a") {
        console.error(
          `⚠ ${domain.id}: expected Path A but got ${mode} — recording honestly (the model decides)`,
        );
      }

      // Component coverage: at least the expected core set must be selected.
      const missing = domain.expect.components.filter((component) => !selected.includes(component));
      if (mode === "path_a" && missing.length > 0) {
        fail(`${domain.id}: expected components missing from selection: ${missing.join(", ")}`);
      }

      results.push({
        domain: domain.id,
        mode,
        done,
        selectedShadcnComponents: selected,
        ...(slotContract === undefined ? {} : { slotContract }),
        files: envelope.data?.files ?? [],
      });
      console.log(
        `  → mode=${mode} done=${done} components=[${selected.join(", ")}] files=${(envelope.data?.files ?? []).length}`,
      );
      if (index < DOMAINS.length - 1) {
        // Polite pacing for the Free Tier (1-2s between runs).
        spawnSync("sleep", ["2"]);
      }
    }

    const summary = {
      generatedAt: new Date().toISOString(),
      commit,
      node: process.version,
      domains: results,
      verdict: results.every((entry) => entry.done) ? "PASS" : "ATTENTION-REQUIRED",
    };
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(RESULTS, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`✔ 3domain-smoke: ${summary.verdict} → ${RESULTS}`);
    if (summary.verdict !== "PASS") {
      process.exit(1);
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
