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
 * Task 11I FIX 4 — updates `metadata.title` in `src/app/layout.tsx` from
 * the create-next-app DEFAULT ("Create Next App") to the decided app title.
 * ONLY the untouched default is replaced — a user's custom title (or an
 * already-updated one) is never touched. Returns the updated source
 * (unchanged when the default is absent).
 */
export function applyTitleToLayout(layoutSource: string, appTitle: string): string {
  const titlePattern = /title:\s*"Create Next App"/;
  if (!titlePattern.test(layoutSource)) {
    return layoutSource;
  }
  return layoutSource.replace(titlePattern, `title: ${JSON.stringify(appTitle)}`);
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
