import { experimental_decide, generateText } from "ai";
import { describe, expect, it } from "vitest";
import { OrionError } from "@orionstack/core";
import {
  createMockDecisionModel,
  createMockPlannerModel,
  expectOrionErrorCode,
  scanTextForSecretLiterals,
} from "../index";

describe("createMockDecisionModel", () => {
  it("answers sequential turns and records every call", async () => {
    const model = createMockDecisionModel([
      { tone: { choice: "warm-glass", type: "choice" } },
      { risky: { probability: 0.9, type: "boolean" } },
    ]);

    const first = await experimental_decide({
      model,
      questions: {
        tone: {
          criteria: { "cool-glass": null, none: null, "warm-glass": null },
          type: "choice",
        },
      },
      state: [{ type: "json", value: { surface: "card" } }],
    });
    expect(first.answers.tone).toMatchObject({ choice: "warm-glass", type: "choice" });

    const second = await experimental_decide({
      model,
      questions: {
        risky: { instructions: "Is this action destructive?", type: "boolean" },
      },
      state: [{ type: "json", value: { action: "delete-all" } }],
    });
    expect(second.answers.risky).toMatchObject({ probability: 0.9, type: "boolean" });

    expect(model.calls).toHaveLength(2);
    expect(model.calls[0]?.questionIds).toEqual(["tone"]);
    expect(model.calls[1]?.questionTypes).toEqual({ risky: "boolean" });
    expect(model.calls[1]?.answers.risky).toMatchObject({ probability: 0.9 });
    expect(model.provider).toBe("orion.testing");
  });

  it("repeats the last queued turn after exhaustion (idempotency semantics)", async () => {
    const model = createMockDecisionModel([{ keep: { choice: "vercel-mono", type: "choice" } }]);
    for (let index = 0; index < 3; index += 1) {
      const result = await experimental_decide({
        model,
        questions: { keep: { criteria: { "vercel-mono": null }, type: "choice" } },
        state: [],
      });
      expect(result.answers.keep).toMatchObject({ choice: "vercel-mono" });
    }
    expect(model.calls).toHaveLength(3);
  });

  it("supports score answers and surfaces refusals as AI_DecisionRefusalError", async () => {
    const model = createMockDecisionModel([
      {
        blocked: { type: "refusal" },
        complexity: { score: 1.5, type: "score" },
      },
    ]);

    // Raw contract: doDecide hands back the refusal answer verbatim.
    const raw = await model.doDecide({
      questions: {
        blocked: { instructions: "Should this proceed?", type: "boolean" },
        complexity: { criteria: ["trivial", "moderate", "heavy"], type: "score" },
      },
      state: [],
    });
    expect(raw.answers.blocked).toMatchObject({ type: "refusal" });

    // experimental_decide escalates refusals to a typed SDK error.
    await expect(
      experimental_decide({
        model,
        questions: {
          blocked: { instructions: "Should this proceed?", type: "boolean" },
        },
        state: [],
      }),
    ).rejects.toThrow(/refused question "blocked"/);
  });

  it("rejects an empty response queue", () => {
    expect(() => createMockDecisionModel([])).toThrow(TypeError);
  });
});

describe("createMockPlannerModel", () => {
  it("serves sequential generateText responses and records calls", async () => {
    const model = createMockPlannerModel([
      JSON.stringify({ kind: "ui.card", name: "draft" }),
      JSON.stringify({ kind: "ui.card", name: "final" }),
    ]);
    const first = await generateText({ model, prompt: "plan a card" });
    const second = await generateText({ model, prompt: "refine" });
    expect(JSON.parse(first.text)).toMatchObject({ name: "draft" });
    expect(JSON.parse(second.text)).toMatchObject({ name: "final" });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(model.responses).toHaveLength(2);
  });

  it("repeats the last response past exhaustion", async () => {
    const model = createMockPlannerModel([JSON.stringify({ kind: "ui.card", name: "only" })]);
    for (let index = 0; index < 2; index += 1) {
      const result = await generateText({ model, prompt: "plan" });
      expect(JSON.parse(result.text)).toMatchObject({ name: "only" });
    }
  });

  it("rejects an empty response list", () => {
    expect(() => createMockPlannerModel([])).toThrow(TypeError);
  });
});

describe("expectOrionErrorCode", () => {
  it("returns the thrown OrionError for sync throws", async () => {
    const error = await expectOrionErrorCode(() => {
      throw new OrionError("boom", { code: "CONFIG_INVALID" });
    }, "CONFIG_INVALID");
    expect(error.message).toBe("boom");
  });

  it("awaits rejected promises", async () => {
    const error = await expectOrionErrorCode(
      () => Promise.reject(new OrionError("late", { code: "MCP_LOCK_MISMATCH" })),
      "MCP_LOCK_MISMATCH",
    );
    expect(error.code).toBe("MCP_LOCK_MISMATCH");
  });

  it("fails when the callable does not throw", async () => {
    await expect(expectOrionErrorCode(() => 42, "CONFIG_INVALID")).rejects.toThrow(/did not throw/);
  });

  it("fails loudly on code mismatch and non-Orion errors", async () => {
    await expect(
      expectOrionErrorCode(() => {
        throw new OrionError("wrong", { code: "INTERNAL_ERROR" });
      }, "CONFIG_INVALID"),
    ).rejects.toThrow(/expected code "CONFIG_INVALID" but received "INTERNAL_ERROR"/);
    await expect(
      expectOrionErrorCode(() => {
        throw new Error("plain");
      }, "CONFIG_INVALID"),
    ).rejects.toThrow(/non-Orion error/);
  });
});

describe("scanTextForSecretLiterals", () => {
  it("detects every supported credential family with line numbers", () => {
    const content = [
      "const fineGrained = 'github_pat_11ABCDEFGH2abcdefgh3abcde';",
      "const classic = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzABCDEF';",
      // Assembled at runtime so this TEST SOURCE never contains a
      // contiguous Stripe-shaped token (GitHub push protection scans
      // commits, not runtime strings — our scanner scans CONTENT text).
      "const stripe = 'sk_live_@TAIL@';".replace("@TAIL@", "51H8xYzAbCdEfGhIjKlMnOpQr"),
      "const google = 'AIzaSyA1234567890abcdefghijklmnopqrstuv';",
      "const aws = 'AKIAIOSFODNN7EXAMPLE';",
      "const pem = '-----BEGIN PRIVATE KEY-----';",
    ].join("\n");
    const hits = scanTextForSecretLiterals(content);
    const kinds = hits.map((hit) => hit.kind).sort();
    expect(kinds).toEqual([
      "aws-access-key-id",
      "github-classic-pat",
      "github-fine-grained-pat",
      "google-api-key",
      "pem-private-key",
      "stripe-live-secret",
    ]);
    expect(hits.find((hit) => hit.kind === "aws-access-key-id")?.line).toBe(5);
    expect(hits.every((hit) => hit.preview.length > 0)).toBe(true);
  });

  it("does not flag prose, test names, or bare prefixes", () => {
    const safe = [
      "// rotate your ghp_ tokens regularly",
      "it('rejects github_pat_ without a valid tail', () => {});",
      "const docs = 'see AKIA prefix docs';",
      "const note = 'sk_live_ keys must never ship';",
      "export const AIza_REFERENCE = 'docs mention AIza keys';",
    ].join("\n");
    expect(scanTextForSecretLiterals(safe)).toEqual([]);
  });

  it("reports PEM blocks and multi-line content line positions", () => {
    const content = "line one\n\n-----BEGIN RSA PRIVATE KEY-----\nabc";
    const hits = scanTextForSecretLiterals(content);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(3);
    expect(hits[0]?.kind).toBe("pem-private-key");
  });
});
