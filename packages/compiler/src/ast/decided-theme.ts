import { optionChoice, type DecidedUiTree } from "@orionstack/ai";
import { mergeCssTokens } from "./css-vars";

/**
 * Decided-theme applier (Task 10B STEP 4).
 *
 * Applies the decided Tailwind v4 tokens (`@theme inline` / `:root` /
 * `.dark`) and the `tailwind__mode` light/dark class decision to the base
 * canvas files — deterministically, through the existing PostCSS token
 * merger, so developer tokens are never reordered or deleted.
 */

/**
 * Merges the decided `@theme` token overrides into a `globals.css` source.
 * Tokens land in BOTH `:root` and `.dark` (Tailwind v4 tokens inherit; the
 * dark block keeps a coherent standalone palette).
 */
export function applyThemeTokensToGlobals(
  globalsCss: string,
  tokens: Readonly<Record<string, string>>,
): string {
  if (Object.keys(tokens).length === 0) {
    return globalsCss;
  }
  const sets = { dark: { ...tokens }, root: { ...tokens } };
  return mergeCssTokens(globalsCss, sets);
}

/**
 * Upserts or removes the `dark` class on the `<html …>` element of
 * `src/app/layout.tsx`. Handles BOTH className shapes — the plain string
 * (`className="…"`) AND the official `create-next-app@16.5.3` template
 * literal (`className={\`${geistSans.variable} …\`}`) — preserving the
 * dynamic expression and appending/removing `dark` inside it. Returns the
 * updated source (unchanged when the source carries no `<html` tag — the
 * caller surfaces that as a warning, never guesses).
 */
export function applyThemeModeToLayout(layoutSource: string, mode: "dark" | "light"): string {
  const htmlMatch = /<html\b[^>]*>/.exec(layoutSource);
  if (htmlMatch === null) {
    return layoutSource;
  }
  const tag = htmlMatch[0];
  // Template-literal form: className={`…`} — keep the expression dynamic.
  const tplMatch = /className=\{`([^`]*)`\}/.exec(tag);
  if (tplMatch !== null) {
    const classes = (tplMatch[1] ?? "")
      .split(/\s+/)
      .filter((entry) => entry !== "" && entry !== "dark");
    if (mode === "dark") {
      classes.push("dark");
    }
    const replacement =
      mode === "dark" || classes.length > 0 ? `className={\`${classes.join(" ")}\`}` : "";
    const updatedTag =
      replacement === "" ? tag.replace(tplMatch[0], "") : tag.replace(tplMatch[0], replacement);
    return layoutSource.replace(tag, updatedTag);
  }

  const classMatch = /className=\{?["'`]([^"'`]*)["'`]\}?/.exec(tag);
  if (classMatch === null) {
    if (mode !== "dark") {
      return layoutSource;
    }
    return layoutSource.replace(tag, tag.replace(/>$/, ' className="dark">'));
  }

  const classes = (classMatch[1] ?? "")
    .split(/\s+/)
    .filter((entry) => entry !== "" && entry !== "dark");
  if (mode === "dark") {
    classes.push("dark");
  }
  const replacement =
    mode === "dark" || classes.length > 0 ? `className="${classes.join(" ")}"` : "";
  let updatedTag = tag.replace(classMatch[0], replacement);
  if (replacement === "") {
    updatedTag = updatedTag.replace(/\s+/, " ").replace(/\s+>/, ">");
  }
  return layoutSource.replace(tag, updatedTag);
}

/**
 * Reads the decided mode from the tree's component options
 * (`tailwind__mode` reflected option: "dark" | "light" | other). Task 10F
 * STEP 1: raw decision answers are `{ choice }` wrappers — a bare `=== "dark"`
 * never matched them and decided dark mode silently degraded to light.
 */
export function decidedThemeMode(tree: DecidedUiTree): "dark" | "light" {
  return optionChoice(tree.componentOptions, "tailwind__mode") === "dark" ? "dark" : "light";
}
