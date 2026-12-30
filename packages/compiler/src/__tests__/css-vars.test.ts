import { describe, expect, it } from "vitest";
import { fixSelfReferencingFontVars, mergeCssTokens } from "../ast/css-vars";
import { applyThemeTokensToGlobals } from "../ast/decided-theme";

/**
 * Task 11G BUG 4 — the font self-reference cycle: upstream templates can
 * emit `--font-sans: var(--font-sans)` (a declaration that resolves against
 * ITSELF), which is guaranteed-invalid at computed-value time — the browser
 * drops the font stack and renders SERIF. The fixer rewrites the two font
 * cycles to the Geist variables with a system fallback chain, and only
 * touches genuine self-references.
 */

describe("fixSelfReferencingFontVars (Task 11G BUG 4)", () => {
  it("rewrites a --font-sans self-reference to the Geist + system sans stack", () => {
    const css = [":root {", "  --font-sans: var(--font-sans);", "}"].join("\n");
    const fixed = fixSelfReferencingFontVars(css);
    expect(fixed).toContain(
      "--font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;",
    );
    expect(fixed).not.toContain("var(--font-sans)");
  });

  it("rewrites a --font-mono self-reference to the Geist + system mono stack", () => {
    const css = [":root {", "  --font-mono: var(--font-mono);", "}"].join("\n");
    const fixed = fixSelfReferencingFontVars(css);
    expect(fixed).toContain(
      "--font-mono: var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;",
    );
    expect(fixed).not.toContain("var(--font-mono)");
  });

  it("rewrites the cycle inside an @theme block (the shadcn v4 shape)", () => {
    const css = [
      "@theme inline {",
      "  --color-background: var(--background);",
      "  --font-sans: var(--font-sans);",
      "  --font-mono: var(--font-mono);",
      "}",
    ].join("\n");
    const fixed = fixSelfReferencingFontVars(css);
    expect(fixed).toContain(
      "--font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;",
    );
    expect(fixed).toContain("--font-mono: var(--font-geist-mono), ui-monospace,");
    // Intentional aliases with DIFFERENT property names pass through.
    expect(fixed).toContain("--color-background: var(--background);");
  });

  it("leaves a healthy :root --font-sans alias untouched", () => {
    const css = [":root {", "  --font-sans: var(--font-geist-sans);", "}"].join("\n");
    expect(fixSelfReferencingFontVars(css)).toBe(css);
  });

  it("returns the input unchanged when no cycle exists (idempotence)", () => {
    const healthy = [
      "@theme inline {",
      "  --font-sans: var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif;",
      "}",
      ":root {",
      "  --radius: 0.625rem;",
      "}",
    ].join("\n");
    expect(fixSelfReferencingFontVars(healthy)).toBe(healthy);
    // Running the fixer on already-fixed output changes nothing.
    const cyclic = ":root {\n  --font-sans: var(--font-sans);\n}";
    const once = fixSelfReferencingFontVars(cyclic);
    expect(fixSelfReferencingFontVars(once)).toBe(once);
  });

  it("composes with the theme-token merge (fix first, tokens on top)", () => {
    const cyclic = [
      "@theme inline {",
      "  --font-sans: var(--font-sans);",
      "}",
      ":root {",
      "  --background: oklch(1 0 0);",
      "}",
    ].join("\n");
    const fixed = fixSelfReferencingFontVars(cyclic);
    const result = applyThemeTokensToGlobals(fixed, { "--primary": "oklch(0.2 0 0)" });
    // The cycle never survives the pipeline.
    expect(result).not.toContain("var(--font-sans);");
    expect(result).toContain("--primary: oklch(0.2 0 0)");
  });

  it("mergeCssTokens still upserts into existing blocks (regression guard)", () => {
    const css = ":root {\n  --background: white;\n}\n.dark {\n  --background: black;\n}";
    const merged = mergeCssTokens(css, {
      root: { "--background": "oklch(1 0 0)" },
      dark: { "--foreground": "oklch(0.9 0 0)" },
    });
    expect(merged).toContain("--background: oklch(1 0 0)");
    expect(merged).toContain("--foreground: oklch(0.9 0 0)");
  });
});
