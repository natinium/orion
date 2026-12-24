import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OrionError } from "@orionstack/core";
import postcss, { type Root } from "postcss";
import type { OptionAdapter, UnifiedOption } from "../types";
import { toGoogleKey } from "../google-contract";
import { TAILWIND_VERSION } from "../versions";

/**
 * `Tailwind v4` option adapter — parses the project's real
 * `src/app/globals.css` (postcss AST) and reflects the decidable layout /
 * styling options the emitter actually wires: surface mode, container
 * width, density scales, radius, borders, and shadows.
 *
 * All emitted choices are REAL Tailwind v4 utility classes (the emitter
 * writes them verbatim), and `compilerSupported` marks the ones Task 10B's
 * `JsxTreeEmitter` + `@theme` mutator already handle.
 */

/** Real Tailwind v4 max-width utility scale (container options). */
const CONTAINER_WIDTHS = [
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
] as const;

/** Real Tailwind v4 radius utility scale (overlays the `@theme` --radius). */
const RADIUS_SCALE = ["none", "sm", "md", "lg", "xl", "2xl", "full"] as const;

/** Real Tailwind v4 shadow utility scale. */
const SHADOW_SCALE = ["none", "sm", "md", "lg", "xl"] as const;

/** Density conventions the emitter maps to real padding/gap utilities. */
const DENSITY_SCALE = ["compact", "comfortable", "spacious"] as const;

/** Dense→utility mapping for the density choice (emitter contract). */
export const DENSITY_UTILITY_MAP = {
  compact: { padding: "p-4", gap: "gap-3" },
  comfortable: { padding: "p-6", gap: "gap-4" },
  spacious: { padding: "p-10", gap: "gap-6" },
} as const;

/** Extracts `@custom-variant dark` / `.dark` support from a css source. */
export function detectDarkModeSupport(css: string): boolean {
  return css.includes("@custom-variant dark") || /\.dark\s*\{/.test(css);
}

/** Extracts the `--radius` base token value from a css source (when set). */
export function detectRadiusToken(css: string): string | undefined {
  const match = css.match(/--radius:\s*([^;]+);/);
  return match?.[1]?.trim();
}

/** Parses css through postcss (single parse, defensive). */
function parseCss(css: string): Root {
  return postcss.parse(css);
}

/** Counts `@theme` blocks — the mutator hooks exist only when present. */
function countThemeBlocks(root: Root): number {
  let count = 0;
  root.walkAtRules("theme", () => {
    count += 1;
  });
  return count;
}

/** Extracts real Tailwind v4 options for the project rooted at `projectRoot`. */
export function extractTailwindOptions(projectRoot: string): UnifiedOption[] {
  const cssPath = join(projectRoot, "src", "app", "globals.css");
  let css = "";
  if (existsSync(cssPath)) {
    css = readFileSync(cssPath, "utf8");
  } else if (existsSync(join(projectRoot, "globals.css"))) {
    css = readFileSync(join(projectRoot, "globals.css"), "utf8");
  }
  if (css.trim() === "") {
    // No stylesheet to reflect — the adapter still emits the structural
    // choices (they compile against Tailwind's default scale), but the
    // radius token question only appears when the token exists.
    return buildTailwindOptions({ hasThemeBlock: false, darkMode: false, radiusToken: undefined });
  }
  let hasThemeBlock = false;
  let darkMode = false;
  let radiusToken: string | undefined;
  try {
    const root = parseCss(css);
    hasThemeBlock = countThemeBlocks(root) > 0;
    darkMode = detectDarkModeSupport(css);
    radiusToken = detectRadiusToken(css);
  } catch (cause) {
    throw new OrionError(
      `Failed to parse ${cssPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { code: "CONFIG_INVALID" },
    );
  }
  return buildTailwindOptions({ hasThemeBlock, darkMode, radiusToken });
}

interface TailwindContext {
  readonly hasThemeBlock: boolean;
  readonly darkMode: boolean;
  readonly radiusToken: string | undefined;
}

function buildTailwindOptions(context: TailwindContext): UnifiedOption[] {
  const options: UnifiedOption[] = [];
  const add = (option: UnifiedOption): void => {
    options.push(option);
  };

  add({
    key: toGoogleKey("tailwind.mode"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "choice",
    instructions:
      "Surface color mode for the generated UI. light uses the :root tokens, dark uses the .dark tokens, and system follows the user preference via the dark custom variant.",
    criteria: {
      light: "light mode tokens",
      dark: "dark mode tokens",
      system: "follow user system preference",
    },
    defaultValue: "light",
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.max_width"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "choice",
    instructions:
      "Content container width applied to the page shell (real max-w-* utilities; wider values feel editorial, narrower values feel focused).",
    criteria: Object.fromEntries(
      CONTAINER_WIDTHS.map((value) => [value, `max-w-${value} container width`]),
    ),
    defaultValue: "2xl",
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.density"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "choice",
    instructions:
      "Spacing density of the composed surface: compact tightens padding and gaps, comfortable is balanced, spacious breathes.",
    criteria: Object.fromEntries(
      DENSITY_SCALE.map((value) => [
        value,
        `${value} density (${DENSITY_UTILITY_MAP[value].padding}, ${DENSITY_UTILITY_MAP[value].gap})`,
      ]),
    ),
    defaultValue: "comfortable",
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.radius"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "choice",
    instructions:
      "Corner radius of cards, inputs, and buttons (real rounded-* utilities; full produces pill shapes).",
    criteria: Object.fromEntries(RADIUS_SCALE.map((value) => [value, `rounded-${value} corners`])),
    defaultValue: "xl",
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.has_border"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "boolean",
    instructions:
      "Whether composed surfaces draw a hairline border (border-border utility) or rely on background contrast alone.",
    criteria: { true: "draw hairline borders", false: "no borders, contrast only" },
    defaultValue: true,
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.shadow"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "choice",
    instructions:
      "Elevation of the outer surface via real shadow-* utilities; none keeps everything flat.",
    criteria: Object.fromEntries(SHADOW_SCALE.map((value) => [value, `shadow-${value} elevation`])),
    defaultValue: "sm",
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.dark_tokens_ready"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "boolean",
    instructions:
      "Whether the project stylesheet already ships dark-mode token anchors (.dark variables plus the dark custom variant) that the compiler can flip.",
    criteria: { true: "dark tokens present", false: "dark tokens absent" },
    defaultValue: context.darkMode,
    compilerSupported: true,
  });

  add({
    key: toGoogleKey("tailwind.theme_block_ready"),
    library: "tailwind",
    libraryVersion: TAILWIND_VERSION,
    category: "theme_layout",
    kind: "boolean",
    instructions:
      "Whether the stylesheet exposes a Tailwind v4 @theme block the compiler can extend with decided tokens.",
    criteria: { true: "@theme block present", false: "no @theme block" },
    defaultValue: context.hasThemeBlock,
    compilerSupported: true,
  });

  if (context.radiusToken !== undefined) {
    add({
      key: toGoogleKey("tailwind.radius_token"),
      library: "tailwind",
      libraryVersion: TAILWIND_VERSION,
      category: "theme_layout",
      kind: "choice",
      instructions:
        "Base --radius token value detected in the stylesheet; the emitter rewrites this token when the decided radius differs.",
      criteria: {
        small: "0.375rem base radius",
        medium: "0.625rem base radius",
        large: "1rem base radius",
      },
      defaultValue: context.radiusToken,
      compilerSupported: true,
    });
  }

  return options;
}

/** The Tailwind `OptionAdapter`. */
export function createTailwindAdapter(): OptionAdapter {
  return {
    id: "tailwind",
    async extract(projectRoot: string): Promise<UnifiedOption[]> {
      return extractTailwindOptions(projectRoot);
    },
  };
}
