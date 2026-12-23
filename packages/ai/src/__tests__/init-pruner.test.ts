import { describe, expect, it } from "vitest";
import { pruneInitQuestions, pruneInitQuestionsOffline } from "../decide/init-pruner";
import { resolveDecisionModel } from "../decide/resolve-model";
import { createMockDecisionModel } from "@orionstack/testing";

/** Init question pruner: offline heuristics + decision-model path. */

describe("pruneInitQuestionsOffline", () => {
  it("extracts db/deploy/name/needsAuth deterministically", () => {
    const result = pruneInitQuestionsOffline(
      "create a postgres docker app named my-saas with login for users",
    );
    expect(result).toEqual({
      db: "postgres",
      deploy: "docker",
      needsAuth: true,
      mode: "offline-heuristic",
      suggestedName: "my-saas",
    });
  });

  it("maps sqlite/turso to libsql and vercel/serverless to vercel", () => {
    expect(pruneInitQuestionsOffline("sqlite turso edge app").db).toBe("libsql");
    expect(pruneInitQuestionsOffline("deploy on vercel serverless").deploy).toBe("vercel");
  });

  it("defaults to needsAuth=false with no keywords and no name", () => {
    const result = pruneInitQuestionsOffline("a plain app");
    expect(result).toEqual({
      needsAuth: false,
      mode: "offline-heuristic",
    });
  });

  it("same prompt → byte-identical result (determinism contract)", () => {
    const prompt = "create a libsql vercel app named ledger-pro with auth";
    expect(JSON.stringify(pruneInitQuestionsOffline(prompt))).toBe(
      JSON.stringify(pruneInitQuestionsOffline(prompt)),
    );
  });
});

describe("pruneInitQuestions (decision-model path)", () => {
  it("uses the mock decision model and records the questions", async () => {
    const model = createMockDecisionModel([
      {
        db: { choice: "postgres", type: "choice" },
        deploy: { choice: "docker", type: "choice" },
        needsAuth: { probability: 0.1, type: "boolean" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    const result = await pruneInitQuestions({
      prompt: "a billing dashboard app named acme",
      resolution,
    });
    expect(result.mode).toBe("decision-model");
    expect(result.db).toBe("postgres");
    expect(result.deploy).toBe("docker");
    expect(result.needsAuth).toBe(false);
    expect(model.calls).toHaveLength(1);
    expect([...(model.calls[0]?.questionIds ?? [])].sort()).toEqual(["db", "deploy", "needsAuth"]);
  });

  it("explicit CLI flags always win over the model", async () => {
    const model = createMockDecisionModel([
      {
        db: { choice: "postgres", type: "choice" },
        deploy: { choice: "docker", type: "choice" },
        needsAuth: { probability: 1, type: "boolean" },
      },
    ]);
    const resolution = await resolveDecisionModel({ env: {}, explicitModel: model });
    const result = await pruneInitQuestions({
      flags: { db: "libsql", name: "flagged-name" },
      prompt: "postgres docker app",
      resolution,
    });
    expect(result.db).toBe("libsql");
    expect(result.suggestedName).toBe("flagged-name");
    expect(result.deploy).toBe("docker");
  });

  it("falls back to offline heuristics when nothing is configured", async () => {
    const result = await pruneInitQuestions({ prompt: "postgres docker app named acme" });
    expect(result.mode).toBe("offline-heuristic");
    expect(result.db).toBe("postgres");
    expect(result.deploy).toBe("docker");
    expect(result.suggestedName).toBe("acme");
  });
});
