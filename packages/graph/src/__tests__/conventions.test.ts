import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inspectProjectConventions } from "../project-conventions";

/**
 * Task 12A STEP 1 — the brownfield convention matrix: lockfile-first
 * package-manager detection, `app/` vs `src/app`, `~/` vs `@/`, Tailwind
 * v3/v4, existing `components.json`, and the toolchain scan.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-graph-conventions-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

function repo(name: string, files: Record<string, string>): string {
  const root = join(tempRoot, name);
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

describe("inspectProjectConventions (Task 12A STEP 1)", () => {
  it("detects app/ + ~/ alias + npm + eslint on a brownfield repo", () => {
    const root = repo("brownfield-npm", {
      "package.json": JSON.stringify({
        name: "app",
        scripts: { lint: "eslint ." },
        devDependencies: { eslint: "^9", tailwindcss: "^3.4.0" },
      }),
      "package-lock.json": "{}",
      "tsconfig.json":
        '{\n  // jsonc comment\n  "compilerOptions": {\n    "paths": { "~/*": ["./app/*"] },\n  },\n}',
      "app/page.tsx": "export default function Home() { return null; }\n",
      "eslint.config.mjs": "export default [];\n",
    });
    const conventions = inspectProjectConventions(root);
    expect(conventions.packageManager).toBe("npm");
    expect(conventions.router).toBe("app");
    expect(conventions.appDir).toBe("app");
    expect(conventions.srcDir).toBe(false);
    expect(conventions.alias).toBe("~");
    expect(conventions.tailwind).toBe("v3");
    expect(conventions.hasShadcn).toBe(false);
    expect(conventions.toolchain.eslint).toBe(true);
    expect(conventions.scripts.lint).toBe("eslint .");
  });

  it("detects src/app + pnpm + components.json theme + existing primitives", () => {
    const root = repo("orion-canvas", {
      "package.json": JSON.stringify({
        name: "app",
        devDependencies: { tailwindcss: "^4.0.0", vitest: "5.1.2" },
      }),
      "pnpm-lock.yaml": "",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } },
      }),
      "components.json": JSON.stringify({
        style: "nova",
        aliases: { ui: "@/components/ui", utils: "@/lib/utils" },
      }),
      "src/app/page.tsx": "export default function Home() { return null; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/components/kpi-card.tsx": "export function KpiCard() { return null; }\n",
    });
    const conventions = inspectProjectConventions(root);
    expect(conventions.packageManager).toBe("pnpm");
    expect(conventions.appDir).toBe("src/app");
    expect(conventions.srcDir).toBe(true);
    expect(conventions.alias).toBe("@");
    expect(conventions.tailwind).toBe("v4");
    expect(conventions.hasShadcn).toBe(true);
    expect(conventions.shadcnConfig?.style).toBe("nova");
    expect(conventions.shadcnConfig?.aliases?.ui).toBe("@/components/ui");
    expect(conventions.existingUiComponents).toEqual(["button"]);
    expect(conventions.existingCustomComponents).toEqual(["kpi-card"]);
    expect(conventions.toolchain.vitest).toBe(true);
  });

  it("detects bun via bun.lock and defaults the alias to @", () => {
    const root = repo("bun-app", {
      "package.json": JSON.stringify({ name: "app", dependencies: { next: "16.5.3" } }),
      "bun.lock": "{}",
      "app/page.tsx": "export default function Home() { return null; }\n",
    });
    const conventions = inspectProjectConventions(root);
    expect(conventions.packageManager).toBe("bun");
    expect(conventions.alias).toBe("@");
    expect(conventions.isNext).toBe(true);
    expect(conventions.router).toBe("app");
  });
});
