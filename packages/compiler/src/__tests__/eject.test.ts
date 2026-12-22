import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runEject } from "../eject";

describe("runEject", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "orion-eject-"));
    // Minimal ejected-app fixture: package.json + src consumers.
    writeFileSync(
      join(projectRoot, "package.json"),
      `${JSON.stringify(
        {
          name: "eject-fixture",
          version: "0.1.0",
          dependencies: {
            "@orionstack/core": "0.1.0",
            "@orionstack/next": "0.1.0",
            next: "16.5.3",
            react: "19.3.1",
          },
          devDependencies: { typescript: "7.1.2" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    mkdirSync(join(projectRoot, "src/app"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/app/page.tsx"),
      [
        'import { getServerQueryClient } from "@orionstack/next";',
        'import { OrionHydrate } from "@orionstack/next/client";',
        'import { OrionError, type OrionSessionDto } from "@orionstack/core";',
        "",
        "export function page(session: OrionSessionDto): string {",
        "  void getServerQueryClient;",
        "  void OrionHydrate;",
        '  return new OrionError("demo", { code: "CONFIG_INVALID" }).toJson().error.code;',
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    mkdirSync(join(projectRoot, "src/lib"), { recursive: true });
    writeFileSync(
      join(projectRoot, "src/lib/auth.ts"),
      [
        'import { createDalSessionGuard } from "@orionstack/next";',
        "",
        "export const authDal = createDalSessionGuard({ async resolveSession() {",
        "  return null;",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
  });

  afterAll(() => {
    rmSync(projectRoot, { force: true, recursive: true });
  });

  it("inlines helpers, rewrites imports, and cleans package.json", async () => {
    const result = await runEject({ overwrite: true, projectRoot });

    // Inlined files exist with rewritten internals.
    for (const relPath of [
      "src/lib/orion/core.ts",
      "src/lib/orion/index.ts",
      "src/lib/orion/query.tsx",
      "src/lib/orion/query-client.tsx",
      "src/lib/orion/auth-dal.ts",
      "src/lib/orion/mcp.ts",
      "src/lib/orion/client.ts",
    ]) {
      expect(existsSync(join(projectRoot, relPath)), relPath).toBe(true);
    }
    const core = readFileSync(join(projectRoot, "src/lib/orion/core.ts"), "utf8");
    expect(core).toContain("export class OrionError");
    expect(core).toContain("OrionSessionDto");
    const authDal = readFileSync(join(projectRoot, "src/lib/orion/auth-dal.ts"), "utf8");
    expect(authDal).not.toContain("@orionstack/core");
    expect(authDal).toContain('./core"');

    // Project imports rewritten to the local barrel.
    const page = readFileSync(join(projectRoot, "src/app/page.tsx"), "utf8");
    expect(page).toContain('@/lib/orion"');
    expect(page).toContain('@/lib/orion/client"');
    expect(page).toContain('@/lib/orion/core"');
    expect(page).not.toContain("@orionstack/");
    expect(result.rewrittenImports).toBe(4);
    const auth = readFileSync(join(projectRoot, "src/lib/auth.ts"), "utf8");
    expect(auth).toContain('@/lib/orion"');
    expect(auth).not.toContain("@orionstack/next");

    // package.json cleaned.
    const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(packageJson.dependencies["@orionstack/next"]).toBeUndefined();
    expect(packageJson.dependencies["@orionstack/core"]).toBeUndefined();
    expect(packageJson.dependencies.next).toBe("16.5.3");
    expect([...result.flush.updated].sort()).toEqual([
      "package.json",
      "src/app/page.tsx",
      "src/lib/auth.ts",
    ]);
  });
});
