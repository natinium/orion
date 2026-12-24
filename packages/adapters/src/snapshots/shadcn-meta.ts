/**
 * Verified offline snapshot of REAL `shadcn@4.24.1` preset metadata and
 * component variants, captured from:
 *
 * - `shadcn@4.24.1` `dist/preset/index.js` exports (`PRESET_*` axes) — the
 *   same values `shadcn init` prompts for;
 * - `https://ui.shadcn.com/r/index.json` — the installable primitive index;
 * - `https://ui.shadcn.com/r/styles/new-york/{button,badge}.json` — the cva
 *   variant maps shipped in the component sources.
 *
 * CI unit tests and offline builds run against this snapshot; the live
 * refresh path (`fetchLiveShadcnMeta`) can re-capture updated data with
 * `--online` and falls back here on any network failure.
 */

/** shadcn version this snapshot was captured from. */
export const SHADCN_SNAPSHOT_VERSION = "4.24.1";

/** Real preset axes exported by `shadcn@4.24.1` (append-only upstream). */
export const SHADCN_PRESET_AXES = {
  style: ["nova", "vega", "maia", "lyra", "mira", "luma", "sera", "rhea"],
  base: ["radix", "base", "aria", "ui-sdk"],
  baseColor: ["neutral", "stone", "zinc", "gray", "mauve", "olive", "mist", "taupe"],
  theme: [
    "neutral",
    "stone",
    "zinc",
    "gray",
    "amber",
    "blue",
    "cyan",
    "emerald",
    "fuchsia",
    "green",
    "indigo",
    "lime",
    "orange",
    "pink",
    "purple",
    "red",
    "rose",
    "sky",
    "teal",
    "violet",
    "yellow",
    "mauve",
    "olive",
    "mist",
    "taupe",
  ],
  font: [
    "inter",
    "noto-sans",
    "nunito-sans",
    "figtree",
    "roboto",
    "raleway",
    "dm-sans",
    "public-sans",
    "outfit",
    "jetbrains-mono",
    "geist",
    "geist-mono",
    "lora",
    "merriweather",
    "playfair-display",
    "noto-serif",
    "roboto-slab",
    "oxanium",
    "manrope",
    "space-grotesk",
    "montserrat",
    "ibm-plex-sans",
    "source-sans-3",
    "instrument-sans",
    "eb-garamond",
    "instrument-serif",
  ],
  radius: ["default", "none", "small", "medium", "large"],
  iconLibrary: ["lucide", "hugeicons", "tabler", "phosphor", "remixicon"],
  menuColor: ["default", "inverted", "default-translucent", "inverted-translucent"],
  menuAccent: ["subtle", "bold"],
} as const;

/** Real `DEFAULT_PRESET_CONFIG` from `shadcn@4.24.1`. */
export const SHADCN_DEFAULT_PRESET = {
  menuColor: "default",
  menuAccent: "subtle",
  radius: "default",
  font: "inter",
  iconLibrary: "lucide",
  theme: "neutral",
  baseColor: "neutral",
  style: "nova",
  chartColor: "neutral",
  fontHeading: "inherit",
} as const;

/** Real cva `variant` map from `ui.shadcn.com/r/styles/new-york/button.json`. */
export const SHADCN_BUTTON_VARIANTS = [
  "default",
  "destructive",
  "outline",
  "secondary",
  "ghost",
  "link",
] as const;

/** Real cva `size` map from the same button registry item. */
export const SHADCN_BUTTON_SIZES = ["default", "sm", "lg", "icon"] as const;

/** Real cva `variant` map from `ui.shadcn.com/r/styles/new-york/badge.json`. */
export const SHADCN_BADGE_VARIANTS = ["default", "secondary", "destructive", "outline"] as const;

/**
 * Installable primitives from `ui.shadcn.com/r/index.json` (65 registry:ui
 * items) — the option choices for "which components does this UI need".
 */
export const SHADCN_PRIMITIVES = [
  "accordion",
  "alert",
  "alert-dialog",
  "aspect-ratio",
  "attachment",
  "avatar",
  "badge",
  "breadcrumb",
  "bubble",
  "button",
  "button-group",
  "calendar",
  "card",
  "carousel",
  "chart",
  "checkbox",
  "code-block",
  "collapsible",
  "combobox",
  "command",
  "context-menu",
  "dialog",
  "direction",
  "drawer",
  "dropdown-menu",
  "empty",
  "field",
  "form",
  "hover-card",
  "input",
  "input-group",
  "input-otp",
  "item",
  "kbd",
  "label",
  "marker",
  "menubar",
  "message",
  "message-scroller",
  "native-select",
  "navigation-menu",
  "pagination",
  "popover",
  "progress",
  "questionnaire",
  "radio-group",
  "resizable",
  "scroll-area",
  "select",
  "separator",
  "sheet",
  "sidebar",
  "skeleton",
  "slider",
  "sonner",
  "spinner",
  "switch",
  "table",
  "tabs",
  "textarea",
  "toast",
  "toggle",
  "toggle-group",
  "tooltip",
  "trace",
] as const;

/** Names of the real preset axes (keys of {@link SHADCN_PRESET_AXES}). */
export type ShadcnPresetAxisName = keyof typeof SHADCN_PRESET_AXES;
