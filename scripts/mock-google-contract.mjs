#!/usr/bin/env node
/**
 * OFFLINE VALIDATION FIXTURE — a deterministic local stand-in for the Google
 * `v1beta/decisions` + `:generateContent` wire, used ONLY to validate bench
 * plumbing (spawn flows, compile gates, Playwright/axe harness) without
 * burning quota or needing a live key.
 *
 *  ┌──────────────────────────────────────────────────────────────────────┐
 *  │  NEVER feed output produced against this fixture into                │
 *  │  `bench/results/*.json` — Task 10C results must be 100% real calls.  │
 *  │  Always run live benchmarks with ORION_BENCH_BASE_URL unset.         │
 *  └──────────────────────────────────────────────────────────────────────┘
 *
 * Endpoints served (same paths as the real API):
 *   POST /v1beta/decisions                     — decision answers
 *   POST /v1beta/models/<id>:generateContent   — extraction JSON
 *
 * Usage: node scripts/mock-google-contract.mjs [port]
 * Then:  ORION_BENCH_BASE_URL=http://127.0.0.1:<port>/v1beta node bench/run-live-3style.mjs --out /tmp/...
 */

import { createServer } from "node:http";

const PORT = Number(process.argv[2] ?? 45219);

/** Deterministic decision answers for the structural grammar keys. */
const CHOICE_OVERRIDES = {
  layout__root_shell: "centered_card",
  layout__outer_surface: "card",
  layout__max_width: "lg",
  layout__region_0: "form",
  layout__region_1: "list",
  layout__region_2: "stats_bar",
  layout__region_3: "footer",
  form__engine: "react_state",
  form__layout: "stacked_col",
  form__input_kind: "input",
  list__item_style: "divider_rows",
  tailwind__radius: "0.625rem",
};

const SCORE_OVERRIDES = {
  layout__region_count: 1, // → 2 regions (form + list) — a compilable app
};

/** The extraction values the fixture returns (f0..f8 field order). */
const EXTRACTION_VALUES = {
  f0: "Warm Checklist",
  f1: "todo",
  f2: "My Day",
  f3: "Small wins, tracked kindly",
  f4: "Add a task...",
  f5: "Send",
  f6: "Nothing here yet — add your first task.",
  f7: ["All", "Active", "Completed"],
  f8: JSON.stringify([
    { name: "title", label: "Title", kind: "text" },
    { name: "priority", label: "Priority", kind: "enum", enumValues: ["low", "med", "high"] },
  ]),
};

function decisionAnswer(id, question) {
  const type = typeof question === "object" && question !== null ? question.type : undefined;
  // Contract facts (AI SDK decide checks + provider response schema):
  // - choice must be a label of the criteria map; score in [0, levels-1];
  // - the provider schema REQUIRES `probabilities` on choice/score answers;
  // - distributions must sum to exactly 1 (tolerance 1e-6) and a score must
  //   equal its probability-weighted mean — degenerate distributions
  //   (winner = 1, rest = 0) satisfy every check exactly.
  if (SCORE_OVERRIDES[id] !== undefined || type === "score") {
    const criteria = question?.criteria;
    const levelCount = Math.max(
      Array.isArray(criteria) ? criteria.length : Object.keys(criteria ?? {}).length,
      2,
    );
    const score = Math.min(SCORE_OVERRIDES[id] ?? 0, levelCount - 1);
    const probabilities = {};
    for (let index = 0; index < levelCount; index += 1) {
      probabilities[String(index)] = index === score ? 1 : 0;
    }
    return { type: "score", score, probabilities, confidence: 0.91 };
  }
  if (type === "choice" || CHOICE_OVERRIDES[id] !== undefined) {
    const criteria =
      typeof question?.criteria === "object" && question.criteria !== null
        ? question.criteria
        : { other: "fallback" };
    const labels = Object.keys(criteria);
    const override = CHOICE_OVERRIDES[id];
    const choice =
      override !== undefined && labels.includes(override) ? override : (labels[0] ?? "other");
    const probabilities = {};
    for (const label of labels) {
      probabilities[label] = label === choice ? 1 : 0;
    }
    return { type: "choice", choice, probabilities, confidence: 0.92 };
  }
  // boolean → noul
  return { type: "noul", noul: 0.93, confidence: 0.94 };
}

function readBody(request) {
  return new Promise((resolveBody) => {
    let data = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      data += chunk;
    });
    request.on("end", () => resolveBody(data));
  });
}

const server = createServer(async (request, response) => {
  const url = request.url ?? "";
  const body = await readBody(request);
  if (process.env.FIXTURE_LOG === "1") {
    console.log(`[fixture] ${request.method} ${url} (${body.length} bytes)`);
  }
  if (process.env.FIXTURE_DUMP === "1") {
    const { writeFileSync: dump } = await import("node:fs");
    dump(`/tmp/fixture-last-request.json`, body, "utf8");
  }

  if (url.includes("/decisions") && request.method === "POST") {
    let parsed = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      parsed = {};
    }
    const questions = parsed.questions ?? {};
    const answers = {};
    for (const [id, question] of Object.entries(questions)) {
      answers[id] = decisionAnswer(id, question);
    }
    const payload = {
      answers,
      usage: { total_input_tokens: 421, total_output_tokens: 0, total_tokens: 421 },
    };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
    return;
  }

  if (url.includes(":generateContent") && request.method === "POST") {
    const payload = {
      candidates: [
        {
          content: { parts: [{ text: JSON.stringify(EXTRACTION_VALUES) }], role: "model" },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 88, candidatesTokenCount: 152, totalTokenCount: 240 },
    };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
    return;
  }

  response.writeHead(404, { "content-type": "application/json" });
  response.end(
    JSON.stringify({ error: { message: `fixture: no route for ${url}`, code: "not_found" } }),
  );
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `mock-google-contract fixture listening on http://127.0.0.1:${PORT}/v1beta\n` +
      `OFFLINE VALIDATION ONLY — never commit output produced through it.`,
  );
});
