import { describe, expect, it } from "vitest";
import { validateCompatibility } from "../compatibility";

describe("validateCompatibility", () => {
  it("accepts the canonical libsql/vercel ten-plugin matrix", () => {
    const report = validateCompatibility({
      db: "libsql",
      deploy: "vercel",
      framework: "next",
      plugins: Array.from({ length: 10 }, (_, index) => ({ id: `plugin-${index}` })),
    });
    expect(report.warnings).toEqual([]);
  });

  it("blocks SQUAT_BLOCKLIST packages with DEPENDENCY_SQUAT_BLOCKED", () => {
    for (const blocked of ["autumn", "paystack", "wasp", "@useautumn/autumn"]) {
      expect(() =>
        validateCompatibility({
          db: "libsql",
          deploy: "vercel",
          dependencies: { [blocked]: "^1.0.0" },
        }),
      ).toThrowError(new RegExp(`blocked package|${blocked}`));
    }
    // The error carries the security exit code and the package list.
    try {
      validateCompatibility({
        db: "libsql",
        deploy: "vercel",
        dependencies: { paystack: "^1.0.0", chapa: "^2.0.0" },
      });
      expect.unreachable("squat packages must be rejected");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("DEPENDENCY_SQUAT_BLOCKED");
      expect((error as { details?: { blocked?: string[] } }).details?.blocked?.sort()).toEqual([
        "chapa",
        "paystack",
      ]);
    }
  });

  it("blocks squats in devDependencies too", () => {
    expect(() =>
      validateCompatibility({
        db: "libsql",
        deploy: "docker",
        devDependencies: { "chapa-node": "^1.0.0" },
      }),
    ).toThrowError(/chapa-node/);
  });

  it("rejects invalid config matrices (unknown db/deploy/framework)", () => {
    expect(() => validateCompatibility({ db: "mysql", deploy: "vercel" })).toThrowError(
      /Unsupported database "mysql"/,
    );
    expect(() => validateCompatibility({ db: "libsql", deploy: "fly.io" })).toThrowError(
      /Unsupported deploy target "fly\.io"/,
    );
    expect(() =>
      validateCompatibility({ db: "libsql", deploy: "vercel", framework: "vue" }),
    ).toThrowError(/Unsupported framework "vue"/);
  });

  it("warns above the 18-plugin soft threshold but still passes", () => {
    const report = validateCompatibility({
      db: "postgres",
      deploy: "docker",
      plugins: Array.from({ length: 19 }, (_, index) => ({ id: `p-${index}` })),
    });
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain("19 plugins exceed the 18-plugin soft threshold");

    // At exactly the threshold: no warning.
    const atThreshold = validateCompatibility({
      db: "postgres",
      deploy: "docker",
      plugins: Array.from({ length: 18 }, (_, index) => ({ id: `p-${index}` })),
    });
    expect(atThreshold.warnings).toEqual([]);
  });
});
