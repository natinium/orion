import { describe, expect, it } from "vitest";
import { FreeformUiSpecSchema } from "@orionstack/ai";
import { buildDecidedUiTree } from "@orionstack/ai";
import {
  applyThemeModeToLayout,
  applyThemeTokensToGlobals,
  decidedThemeMode,
} from "../ast/decided-theme";
import { mergeCssTokens } from "../ast/css-vars";

/** Decided-theme applier: token upserts + light/dark layout class flips. */

const SPEC = FreeformUiSpecSchema.parse({
  appTitle: "Orion Todo",
  entityName: "todo",
  heading: "Todos",
  inputPlaceholder: "Add a todo",
  submitLabel: "Add",
  emptyStateText: "Nothing here yet.",
  fields: [{ name: "title", label: "Title", kind: "text" }],
});

const CANVAS_CSS = `@import "tailwindcss";

@theme inline {
  --color-background: var(--background);
}

:root {
  --background: oklch(1 0 0);
  --radius: 0.625rem;
}

.dark {
  --background: oklch(0.145 0 0);
  --radius: 0.625rem;
}
`;

describe("applyThemeTokensToGlobals", () => {
  it("upserts decided tokens into :root and .dark without touching others", () => {
    const updated = applyThemeTokensToGlobals(CANVAS_CSS, {
      "--radius": "0.5rem",
      "--font-display": "1rem",
    });
    expect(updated).toContain("--radius: 0.5rem;");
    expect(updated).toContain("--font-display: 1rem;");
    expect(updated).toContain("--background: oklch(1 0 0);"); // untouched token
    const parsed = mergeCssTokens(updated, {});
    expect(parsed).toContain("@theme inline");
  });

  it("returns the source unchanged for empty token sets", () => {
    expect(applyThemeTokensToGlobals(CANVAS_CSS, {})).toBe(CANVAS_CSS);
  });
});

describe("applyThemeModeToLayout", () => {
  const layout = `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={\`\${noto.variable} antialiased\`}>{children}</body>
    </html>
  );
}
`;

  it("adds the dark class when the decision is dark", () => {
    const updated = applyThemeModeToLayout(layout, "dark");
    expect(updated).toContain('<html lang="en" className="dark">');
  });

  it("is idempotent when dark is already applied", () => {
    const once = applyThemeModeToLayout(layout, "dark");
    expect(applyThemeModeToLayout(once, "dark")).toBe(once);
  });

  it("removes the dark class when the decision is light", () => {
    const dark = applyThemeModeToLayout(layout, "dark");
    const light = applyThemeModeToLayout(dark, "light");
    expect(light).toContain('<html lang="en">');
    expect(light).not.toContain('className="dark"');
  });

  it("appends dark to an EXISTING className without dropping classes", () => {
    const withClass = layout.replace(
      '<html lang="en">',
      '<html lang="en" className="scroll-smooth">',
    );
    const dark = applyThemeModeToLayout(withClass, "dark");
    expect(dark).toContain('className="scroll-smooth dark"');
  });

  it("returns the source unchanged when no <html> tag exists", () => {
    expect(applyThemeModeToLayout("export {};", "dark")).toBe("export {};");
  });

  it("appends dark INSIDE the official create-next-app template-literal className", () => {
    // The official CNA 16.5.3 layout spans multiple lines and uses a
    // dynamic className — the dark class must be appended INSIDE the
    // template literal without touching the font variables.
    const layout = `import "./globals.css";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={\`\${geistSans.variable} \${geistMono.variable} h-full antialiased\`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
`;
    const dark = applyThemeModeToLayout(layout, "dark");
    expect(dark).toContain("h-full antialiased dark");
    expect(dark).toContain("${geistSans.variable}");
    expect(dark).toContain("${geistMono.variable}");
    // Light mode leaves the official layout byte-identical.
    expect(applyThemeModeToLayout(layout, "light")).toBe(layout);
  });
});

describe("decidedThemeMode", () => {
  it("reads the reflected tailwind__mode answer (default light)", () => {
    const dark = buildDecidedUiTree(
      SPEC,
      {
        rootShell: "centered_card",
        outerSurface: "card",
        maxWidth: "lg",
        hasHeader: true,
        activeRegions: ["list"],
        answers: { tailwind__mode: "dark" },
      },
      { answers: {} },
    );
    expect(decidedThemeMode(dark)).toBe("dark");

    const light = buildDecidedUiTree(
      SPEC,
      {
        rootShell: "centered_card",
        outerSurface: "card",
        maxWidth: "lg",
        hasHeader: true,
        activeRegions: ["list"],
        answers: {},
      },
      { answers: {} },
    );
    expect(decidedThemeMode(light)).toBe("light");
  });
});
