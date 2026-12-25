import { describe, expect, it } from "vitest";
import { auditDependencies } from "../dep-audit";

/** Dependency audit: squat rejection, semver floors, provenance presence. */

describe("auditDependencies", () => {
  it("rejects every SQUAT_BLOCKLIST name from either dependency section", () => {
    const findings = auditDependencies({
      dependencies: {
        autumn: "^1.0.0",
        "@useautumn/autumn": "^1.0.0",
        chapa: "^2.0.0",
      },
      devDependencies: {
        "chapa-node": "^1.0.0",
        paystack: "^2.0.0",
        wasp: "^0.14.0",
      },
    });
    const squats = findings.filter((f) => f.ruleId === "orion/no-squat-dependency");
    expect(squats).toHaveLength(6);
    expect(squats.every((f) => f.severity === "error")).toBe(true);
    expect(squats.every((f) => f.file === "package.json")).toBe(true);
    expect(squats[0]?.fixHint).toContain("autumn-js");
  });

  it("flags next below its floor (16.x modern, 15.x fallback)", () => {
    const findings = auditDependencies({
      dependencies: { next: "^16.4.0" },
    });
    expect(findings.some((f) => f.message.includes("minimum safe floor 16.5.2"))).toBe(true);

    const legacy = auditDependencies({ dependencies: { next: "^15.4.0" } });
    expect(legacy.some((f) => f.message.includes("minimum safe floor 15.5.31"))).toBe(true);

    const okModern = auditDependencies({ dependencies: { next: "^16.5.3" } });
    expect(okModern.filter((f) => f.ruleId === "orion/unsafe-dependency-floor")).toEqual([]);
    const okLegacy = auditDependencies({ dependencies: { next: "^15.5.31" } });
    expect(okLegacy.filter((f) => f.ruleId === "orion/unsafe-dependency-floor")).toEqual([]);
  });

  it("flags react below its floor (19.3.x and 19.2.x lines)", () => {
    const findings = auditDependencies({ dependencies: { react: "^19.3.0" } });
    expect(findings.some((f) => f.message.includes("minimum safe floor 19.3.1"))).toBe(true);
    const line192 = auditDependencies({ dependencies: { react: "19.2.0" } });
    expect(line192.some((f) => f.message.includes("minimum safe floor 19.2.3"))).toBe(true);
    const ok = auditDependencies({ dependencies: { react: "19.2.3" } });
    expect(ok.filter((f) => f.ruleId === "orion/unsafe-dependency-floor")).toEqual([]);
  });

  it("flags @modelcontextprotocol/sdk below 1.32.3", () => {
    const findings = auditDependencies({
      dependencies: { "@modelcontextprotocol/sdk": "^1.30.0" },
    });
    expect(findings.some((f) => f.message.includes("1.32.3"))).toBe(true);
    const ok = auditDependencies({
      dependencies: { "@modelcontextprotocol/sdk": "^1.32.3" },
    });
    expect(ok.filter((f) => f.ruleId === "orion/unsafe-dependency-floor")).toEqual([]);
  });

  it("ignores workspace/catalog/file ranges for floors", () => {
    const findings = auditDependencies({
      dependencies: {
        next: "workspace:*",
        react: "catalog:",
        "@modelcontextprotocol/sdk": "file:./vendor/sdk.tgz",
      },
    });
    expect(findings.filter((f) => f.ruleId === "orion/unsafe-dependency-floor")).toEqual([]);
  });

  it("warns when the repository field is absent", () => {
    const findings = auditDependencies({ dependencies: { next: "^16.5.3" } });
    const missing = findings.filter((f) => f.ruleId === "orion/missing-repository-field");
    expect(missing).toHaveLength(1);
    expect(missing[0]?.severity).toBe("warn");

    const present = auditDependencies({
      repository: { url: "https://github.com/natinium/orion" },
      dependencies: {},
    });
    expect(present.filter((f) => f.ruleId === "orion/missing-repository-field")).toEqual([]);
  });

  it("accepts a fully clean, pinned dependency set with repository", () => {
    const findings = auditDependencies({
      repository: "https://github.com/natinium/orion",
      dependencies: {
        next: "16.5.3",
        react: "19.3.1",
        "@modelcontextprotocol/sdk": "1.32.3",
      },
      devDependencies: { typescript: "7.1.2" },
    });
    expect(findings).toEqual([]);
  });
});

describe("auditDependencies — private app repository skip (Task 10D)", () => {
  it("does NOT warn about a missing repository field on private apps", () => {
    const findings = auditDependencies({
      dependencies: { next: "16.5.3", react: "19.3.1" },
      private: true,
    });
    expect(
      findings.filter((finding) => finding.ruleId === "orion/missing-repository-field"),
    ).toEqual([]);
  });

  it("still warns about a missing repository field on publishable apps", () => {
    const findings = auditDependencies({ dependencies: { next: "16.5.3" } });
    expect(findings.some((finding) => finding.ruleId === "orion/missing-repository-field")).toBe(
      true,
    );
  });
});
