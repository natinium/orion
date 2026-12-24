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
  if (SCORE_OVERRIDES[id] !== undefined || type === "score") {
    return {
      type: "score",
      score: SCORE_OVERRIDES[id] ?? 0,
      probabilities: { 0: 0.9, 1: 0.06, 2: 0.04 },
      confidence: 0.91,
    };
  }
  if (type === "choice" || CHOICE_OVERRIDES[id] !== undefined) {
    const criteria =
      typeof question?.criteria === "object" && question.criteria !== null
        ? question.criteria
        : { other: "fallback" };
    const choice = CHOICE_OVERRIDES[id] ?? Object.keys(criteria)[0] ?? "other";
    const probabilities = {};
    for (const label of Object.keys(criteria)) {
      probabilities[label] = label === choice ? 0.9 : 0.02;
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
