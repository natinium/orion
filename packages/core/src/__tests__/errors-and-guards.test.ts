import { describe, expect, it } from "vitest";
import {
  assertAdapterQuestionSupported,
  checkBlockedPackageName,
  EXIT_CODES,
  err,
  ok,
  OrionError,
  SQUAT_BLOCKLIST,
} from "../index";
import type { Result } from "../index";

describe("OrionError", () => {
  it("formats the stable toJson() envelope", () => {
    const error = new OrionError("Config file is invalid", {
      code: "CONFIG_INVALID",
      details: { path: "orion.config.ts" },
      fixCommand: "orion doctor",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("OrionError");
    expect(error.code).toBe("CONFIG_INVALID");
    expect(error.exitCode).toBe(EXIT_CODES.RUNTIME_ERROR);
    expect(error.toJson()).toEqual({
      ok: false,
      error: {
        code: "CONFIG_INVALID",
        details: { path: "orion.config.ts" },
        fixCommand: "orion doctor",
        message: "Config file is invalid",
      },
    });
  });

  it("supports exit code overrides and native ES cause chaining", () => {
    const cause = new Error("socket hang up");
    const error = new OrionError("Auth infrastructure failed", {
      cause,
      code: "AUTH_INFRA_ERROR",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
    expect(error.exitCode).toBe(EXIT_CODES.VALIDATION_OR_MISSING_FLAGS);
    expect(error.cause).toBe(cause);
    expect(error.fixCommand).toBeUndefined();
    expect(error.details).toBeUndefined();
  });
});

describe("Result helpers", () => {
  it("wraps success and failure discriminants", () => {
    // The annotations themselves are the compile-time assignability proof.
    const success: Result<string> = ok("session");
    const failure: Result<string> = err(
      new OrionError("database unreachable", { code: "AUTH_INFRA_ERROR" }),
    );
    expect(success).toEqual({ ok: true, data: "session" });
    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error.code).toBe("AUTH_INFRA_ERROR");
    }
  });
});

describe("EXIT_CODES", () => {
  it("pins the five governance exit codes", () => {
    expect(EXIT_CODES).toEqual({
      ABORTED_CONFIRMATION: 3,
      OK: 0,
      RUNTIME_ERROR: 1,
      SECURITY_VIOLATION: 4,
      VALIDATION_OR_MISSING_FLAGS: 2,
    });
  });
});

describe("checkBlockedPackageName", () => {
  it("blocks every squat blocklist entry with actionable guidance", () => {
    for (const name of SQUAT_BLOCKLIST) {
      const result = checkBlockedPackageName(name);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeInstanceOf(OrionError);
        expect(result.error.code).toBe("DEPENDENCY_SQUAT_BLOCKED");
        expect(result.error.exitCode).toBe(EXIT_CODES.SECURITY_VIOLATION);
        expect(result.error.fixCommand).toBeTruthy();
        expect(result.error.details).toEqual({ package: name });
      }
    }
  });

  it("allows legitimate packages (exact matching, no substring traps)", () => {
    for (const name of [
      "autumn-js",
      "stripe",
      "@better-auth/stripe",
      "zod",
      "@orionstack/core",
      "wasp-cli-tools",
    ]) {
      const result = checkBlockedPackageName(name);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toBe(name);
      }
    }
  });

  it("normalizes case and whitespace before matching", () => {
    const result = checkBlockedPackageName("  PayStack ");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.details).toEqual({ package: "paystack" });
    }
  });
});

describe("assertAdapterQuestionSupported", () => {
  const choice = {
    id: "db",
    options: ["libsql", "postgres"],
    prompt: "Which database?",
    type: "choice",
  } as const;
  const score = { id: "quality", max: 10, min: 1, prompt: "Rate", type: "score" } as const;
  const boolean = { id: "overwrite", prompt: "Overwrite?", type: "boolean" } as const;
  const box = { id: "notes", prompt: "Extra notes?", type: "box" } as const;

  it("accepts choice, score, and boolean on language-model-adapter tiers", () => {
    expect(() =>
      assertAdapterQuestionSupported("language-model-adapter", [choice, score, boolean]),
    ).not.toThrow();
  });

  it("rejects box questions on language-model-adapter tiers with a typed error", () => {
    try {
      assertAdapterQuestionSupported("language-model-adapter", [choice, box]);
      expect.unreachable("expected DECISION_UNSUPPORTED_BOX to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OrionError);
      if (error instanceof OrionError) {
        expect(error.code).toBe("DECISION_UNSUPPORTED_BOX");
        expect(error.details).toEqual({
          tier: "language-model-adapter",
          unsupportedQuestionIds: ["notes"],
        });
      }
    }
  });

  it("permits box questions on native and mock-or-heuristic tiers", () => {
    expect(() => assertAdapterQuestionSupported("native", [box])).not.toThrow();
    expect(() => assertAdapterQuestionSupported("mock-or-heuristic", [box])).not.toThrow();
  });
});
