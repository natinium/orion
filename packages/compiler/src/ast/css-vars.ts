import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

/**
 * PostCSS token merger for `globals.css`.
 *
 * Tailwind v4 projects carry design tokens in three blocks:
 * - `@theme { … }` at-rule (theme namespace for utility generation),
 * - `:root { … }` (light tokens),
 * - `.dark { … }` (dark tokens).
 *
 * {@link mergeCssTokens} UPSERTS declarations into each block, creating any
 * missing block, and never reorders or deletes existing developer tokens.
 * Formatting differences are irrelevant — the oxfmt pass runs afterwards.
 */

/** Token sets keyed by their Tailwind v4 destination block. */
export interface CssTokenSets {
  /** Declarations merged into the `.dark` rule. */
  readonly dark?: Record<string, string>;
  /** Declarations merged into the `:root` rule. */
  readonly root?: Record<string, string>;
  /** Declarations merged into the `@theme` at-rule. */
  readonly theme?: Record<string, string>;
}

/**
 * Merges `tokens` into a `globals.css` source string and returns the updated
 * CSS. Existing declarations with the same custom property are updated in
 * place; missing ones are appended at the end of the block.
 */
export function mergeCssTokens(globalsCss: string, tokens: CssTokenSets): string {
  const root = postcss.parse(globalsCss);

  if (tokens.theme && Object.keys(tokens.theme).length > 0) {
    upsertIntoBlock(root, "theme", tokens.theme);
  }
  if (tokens.root && Object.keys(tokens.root).length > 0) {
    upsertIntoBlock(root, "root", tokens.root);
  }
  if (tokens.dark && Object.keys(tokens.dark).length > 0) {
    upsertIntoBlock(root, "dark", tokens.dark);
  }

  return root.toString();
}

/** Block kinds we can target. */
type BlockKind = "dark" | "root" | "theme";

/**
 * Task 11G BUG 4 — the font self-reference cycle. Upstream templates can
 * emit `--font-sans: var(--font-sans)` (a declaration resolving against
 * ITSELF — guaranteed-invalid at computed-value time), which makes the
 * browser drop the font stack entirely and render SERIF. The Windows
 * dogfood hit exactly this: after `shadcn init` rewrote globals.css, the
 * page fell back to the browser serif font.
 *
 * {@link fixSelfReferencingFontVars} rewrites the two font cycles to the
 * create-next-app font variables (wired by the layout's Geist className)
 * with a safe system fallback chain — deterministic sans/mono even when the
 * font variable is absent.
 */

/** Replacement value for a self-referencing `--font-sans`. */
const FONT_SANS_FIX = "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif";
/** Replacement value for a self-referencing `--font-mono`. */
const FONT_MONO_FIX =
  "var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/**
 * Rewrites every self-referencing font custom property in a `globals.css`
 * source (`--font-sans: var(--font-sans)` and the mono equivalent) and
 * returns the updated CSS. All other declarations pass through untouched —
 * including intentional aliases like `--color-background: var(--background)`
 * (different property names, not a cycle).
 */
export function fixSelfReferencingFontVars(globalsCss: string): string {
  const root = postcss.parse(globalsCss);
  let changed = false;
  root.walkDecls((decl) => {
    if (decl.prop !== "--font-sans" && decl.prop !== "--font-mono") {
      return;
    }
    const selfReference = new RegExp(`^var\\(\\s*${decl.prop}\\s*\\)$`);
    const value = decl.value.trim();
    if (!selfReference.test(value)) {
      return;
    }
    decl.value = decl.prop === "--font-sans" ? FONT_SANS_FIX : FONT_MONO_FIX;
    changed = true;
  });
  return changed ? root.toString() : globalsCss;
}

/** Selector text for rule-based blocks. */
const RULE_SELECTORS: Record<Exclude<BlockKind, "theme">, string> = {
  dark: ".dark",
  root: ":root",
};

function upsertIntoBlock(
  root: postcss.Root,
  kind: BlockKind,
  declarations: Record<string, string>,
): void {
  const container = findOrCreateContainer(root, kind);
  for (const [property, value] of Object.entries(declarations)) {
    const existing = container.nodes?.find(
      (node): node is postcss.Declaration =>
        node.type === "decl" && (node as postcss.Declaration).prop === property,
    );
    if (existing) {
      existing.value = value;
      continue;
    }
    const declaration = postcss.decl({ prop: property, value });
    container.append(declaration);
  }
}

function findOrCreateContainer(
  root: postcss.Root,
  kind: BlockKind,
): postcss.Container<postcss.ChildNode> {
  if (kind === "theme") {
    const atRule = root.nodes?.find(
      (node): node is postcss.AtRule => node.type === "atrule" && node.name === "theme",
    );
    if (atRule) {
      return atRule;
    }
    const created = postcss.atRule({ name: "theme", params: "" });
    root.append(created);
    return created;
  }

  const selector = RULE_SELECTORS[kind];
  const rule = root.nodes?.find(
    (node): node is postcss.Rule =>
      node.type === "rule" && matchesSelector(node.selector, selector),
  );
  if (rule) {
    return rule;
  }
  const created = postcss.rule({ selector });
  root.append(created);
  return created;
}

/**
 * Selector equality via postcss-selector-parser (robust against spacing and
 * compound selectors like `:root, html`).
 */
function matchesSelector(selectorText: string, target: string): boolean {
  let matched = false;
  selectorParser((ast) => {
    ast.each((selector) => {
      if (selector.toString().replaceAll(/\s+/g, "") === target) {
        matched = true;
      }
    });
  }).processSync(selectorText);
  return matched;
}
