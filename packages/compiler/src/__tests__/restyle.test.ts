import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { restyleExistingProject } from "../surgical/restyle";

/**
 * Task 12B STEP 2 — the surgical restyler updates ONLY theme custom
 * properties + the layout dark class; the user's custom dashboard
 * `page.tsx` stays BYTE-IDENTICAL (zero TSX edits).
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-restyle-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

const CUSTOM_PAGE = `// my own dashboard — DO NOT TOUCH
export default function Dashboard() {
  return <main className="grid grid-cols-3 gap-4">{/* custom widgets */}</main>;
}
`;

function canvas(): string {
  const root = join(tempRoot, `repo-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(root, "src", "app"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "16.5.3", react: "19.3.1" } }),
  );
  writeFileSync(
    join(root, "src", "app", "globals.css"),
    '@import "tailwindcss";\n:root {\n  --radius: 0.5rem;\n  --background: oklch(1 0 0);\n  --primary: oklch(0.4 0 0);\n}\n.dark {\n  --background: oklch(0.2 0 0);\n}\n',
  );
  writeFileSync(
    join(root, "src", "app", "layout.tsx"),
    'import type { Metadata } from "next";\nexport const metadata: Metadata = { title: "My App" };\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n',
  );
  writeFileSync(join(root, "src", "app", "page.tsx"), CUSTOM_PAGE);
  return root;
}

describe("restyleExistingProject (Task 12B STEP 2)", () => {
  it("updates radius tokens + the layout dark class, leaving page.tsx BYTE-IDENTICAL", () => {
    const root = canvas();
    const writes: Record<string, string> = {};
    const result = restyleExistingProject(
      {
        projectRoot: root,
        mode: "dark",
        radius: "0.75rem",
        tokens: { "--primary": "oklch(0.55 0.2 260)" },
      },
      (relPath, content) => {
        writes[relPath] = content;
      },
    );
    expect(result.ok).toBe(true);
    expect(result.files).toContain("src/app/globals.css");
    expect(result.files).toContain("src/app/layout.tsx");
    expect(result.files).not.toContain("src/app/page.tsx");
    // The merged tokens landed; the user's OTHER tokens survived.
    expect(writes["src/app/globals.css"]).toContain("--radius: 0.75rem");
    expect(writes["src/app/globals.css"]).toContain("--primary: oklch(0.55 0.2 260)");
    expect(writes["src/app/globals.css"]).toContain("--background");
    // The layout carries the dark class now.
    expect(writes["src/app/layout.tsx"]).toContain("dark");
    expect(writes["src/app/layout.tsx"]).toContain('"My App"');
    // The custom page is UNTOUCHED on disk.
    expect(readFileSync(join(root, "src", "app", "page.tsx"), "utf8")).toBe(CUSTOM_PAGE);
    // Dry-run: zero writes reach the callback.
    const dry = restyleExistingProject(
      { projectRoot: root, radius: "1rem", dryRun: true },
      (relPath) => {
        throw new Error(`dry-run wrote ${relPath}`);
      },
    );
    expect(dry.ok).toBe(true);
    expect(existsSync(join(root, "src", "app", "page.tsx"))).toBe(true);
  });

  it("a repo without globals.css fails honestly", () => {
    const bare = join(tempRoot, "bare");
    mkdirSync(bare, { recursive: true });
    const result = restyleExistingProject({ projectRoot: bare, radius: "1rem" }, () => {});
    expect(result.ok).toBe(false);
    expect(result.summary).toContain("no globals.css");
  });
});
