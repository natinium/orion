import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OrionError } from "@orionstack/core";
import type { OptionAdapter, OptionCategory, UnifiedOption } from "../types";
import { toGoogleKey } from "../google-contract";
import { resolvePackageRoot } from "../versions";
import {
  SHADCN_BADGE_VARIANTS,
  SHADCN_BUTTON_SIZES,
  SHADCN_BUTTON_VARIANTS,
  SHADCN_DEFAULT_PRESET,
  SHADCN_PRIMITIVES,
  SHADCN_SNAPSHOT_VERSION,
  type ShadcnPresetAxisName,
  SHADCN_PRESET_AXES,
} from "../snapshots/shadcn-meta";

/**
 * `shadcn` option adapter — reflects the REAL preset axes of the installed
 * `shadcn` CLI (`shadcn@4.24.1` `dist/preset` exports), the REAL component
 * variants shipped in the upstream registry (`ui.shadcn.com/r/`), and the
 * installable primitive list.
 *
 * Offline determinism: `extract()` reads the verified snapshot captured from
 * `shadcn@4.24.1`; `fetchLiveShadcnMeta()` (used by `--online` refreshes)
 * re-reads the live package exports and falls back to the snapshot on any
 * network failure. CI never needs a network.
 */

type AxisValues = readonly string[];

/** Lived shape of the preset metadata the adapter consumes. */
export interface ShadcnMeta {
  readonly version: string;
  readonly axes: Readonly<Record<ShadcnPresetAxisName, AxisValues>>;
  readonly defaults: Readonly<Record<string, string>>;
  readonly buttonVariants: readonly string[];
  readonly buttonSizes: readonly string[];
  readonly badgeVariants: readonly string[];
  readonly primitives: readonly string[];
}

/** The verified offline snapshot (bundled — no fs, no Windows path issues). */
export const SHADCN_SNAPSHOT_META: ShadcnMeta = {
  version: SHADCN_SNAPSHOT_VERSION,
  axes: SHADCN_PRESET_AXES,
  defaults: SHADCN_DEFAULT_PRESET,
  buttonVariants: SHADCN_BUTTON_VARIANTS,
  buttonSizes: SHADCN_BUTTON_SIZES,
  badgeVariants: SHADCN_BADGE_VARIANTS,
  primitives: SHADCN_PRIMITIVES,
};

/**
 * Live re-capture of the preset axes from the installed `shadcn` package
 * (dev-dependency of `@orionstack/adapters` in the monorepo). Falls back to
 * the verified snapshot when the package is not installed — callers never
 * break offline.
 */
export async function fetchLiveShadcnMeta(): Promise<ShadcnMeta> {
  try {
    // Task 04 Windows lesson: most `exports` maps forbid the
    // `<pkg>/package.json` subpath — resolve the package ENTRY and walk up to
    // the package root instead of resolving the manifest subpath directly.
    const packageRoot = resolvePackageRoot(fileURLToPath(new URL(".", import.meta.url)), "shadcn");
    if (packageRoot === undefined) {
      return SHADCN_SNAPSHOT_META;
    }
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      version: string;
    };
    // The preset axes live in the package's `./preset` export; import them fresh.
    const presetModule = (await import("shadcn/preset")) as Record<string, unknown>;
    const axes = {
      style: presetModule["PRESET_STYLES"],
      base: presetModule["PRESET_BASES"],
      baseColor: presetModule["PRESET_BASE_COLORS"],
      theme: presetModule["PRESET_THEMES"],
      font: presetModule["PRESET_FONTS"],
      radius: presetModule["PRESET_RADII"],
      iconLibrary: presetModule["PRESET_ICON_LIBRARIES"],
      menuColor: presetModule["PRESET_MENU_COLORS"],
      menuAccent: presetModule["PRESET_MENU_ACCENTS"],
    } as ShadcnMeta["axes"];
    const defaults = presetModule["DEFAULT_PRESET_CONFIG"] as Record<string, string>;
    if (!Array.isArray(axes.style) || axes.style.length === 0) {
      return SHADCN_SNAPSHOT_META;
    }
    return { ...SHADCN_SNAPSHOT_META, version: manifest.version, axes, defaults };
  } catch {
    return SHADCN_SNAPSHOT_META;
  }
}

/** Axis → category + decision-context doc (positive phrasing, full context). */
const AXIS_DOCS: Readonly<
  Record<ShadcnPresetAxisName, { readonly category: OptionCategory; readonly doc: string }>
> = {
  style: {
    category: "theme_layout",
    doc: "shadcn visual style family that shapes every generated component (real `PRESET_STYLES` axis of the installed shadcn CLI).",
  },
  base: {
    category: "theme_layout",
    doc: "Headless primitive base the generated components are built on (real `PRESET_BASES` axis: radix, base, aria, ui-sdk).",
  },
  baseColor: {
    category: "theme_layout",
    doc: "Neutral palette family applied to surfaces and borders (real `PRESET_BASE_COLORS` axis).",
  },
  theme: {
    category: "theme_layout",
    doc: "Accent color theme applied to primary and accent tokens (real `PRESET_THEMES` axis).",
  },
  font: {
    category: "theme_layout",
    doc: "Font pairing wired into the CSS tokens (real `PRESET_FONTS` axis, includes inter, geist, jetbrains-mono).",
  },
  radius: {
    category: "theme_layout",
    doc: "Corner radius scale for cards, inputs, and buttons (real `PRESET_RADII` axis).",
  },
  iconLibrary: {
    category: "page_structure",
    doc: "Icon library the generated components import from (real `PRESET_ICON_LIBRARIES` axis).",
  },
  menuColor: {
    category: "theme_layout",
    doc: "Menu surface treatment for dropdown and navigation surfaces (real `PRESET_MENU_COLORS` axis).",
  },
  menuAccent: {
    category: "theme_layout",
    doc: "Menu accent intensity (real `PRESET_MENU_ACCENTS` axis).",
  },
};

/** Shadcn preset keys Orion's CSS/`components.json` emitter wires today. */
export const WIRED_SHADCN_AXES: readonly ShadcnPresetAxisName[] = [
  "style",
  "baseColor",
  "theme",
  "font",
  "radius",
  "iconLibrary",
];

/** Extracts real shadcn options for the project rooted at `projectRoot`. */
export function extractShadcnOptions(meta: ShadcnMeta = SHADCN_SNAPSHOT_META): UnifiedOption[] {
  const options: UnifiedOption[] = [];

  for (const [axisName, values] of Object.entries(meta.axes) as [
    ShadcnPresetAxisName,
    AxisValues,
  ][]) {
    if (values.length < 2) {
      continue;
    }
    const doc = AXIS_DOCS[axisName];
    const criteria = Object.fromEntries(values.map((value) => [value, `${axisName}: ${value}`]));
    options.push({
      key: toGoogleKey(`shadcn.${axisName}`),
      library: "shadcn",
      libraryVersion: meta.version,
      category: doc.category,
      kind: "choice",
      instructions: doc.doc,
      criteria,
      defaultValue: meta.defaults[axisName] ?? values[0],
      compilerSupported: (WIRED_SHADCN_AXES as readonly string[]).includes(axisName),
    });
  }

  options.push({
    key: toGoogleKey("shadcn.button_variant"),
    library: "shadcn",
    libraryVersion: meta.version,
    category: "region_form",
    kind: "choice",
    instructions:
      "Visual variant of the generated shadcn Button, taken from the real cva variant map of the upstream button registry item.",
    criteria: Object.fromEntries(
      meta.buttonVariants.map((value) => [value, `button variant: ${value}`]),
    ),
    defaultValue: "default",
    compilerSupported: true,
  });

  options.push({
    key: toGoogleKey("shadcn.button_size"),
    library: "shadcn",
    libraryVersion: meta.version,
    category: "region_form",
    kind: "choice",
    instructions:
      "Size of the generated shadcn Button, from the real cva size map of the upstream button registry item.",
    criteria: Object.fromEntries(meta.buttonSizes.map((value) => [value, `button size: ${value}`])),
    defaultValue: "default",
    compilerSupported: true,
  });

  options.push({
    key: toGoogleKey("shadcn.badge_variant"),
    library: "shadcn",
    libraryVersion: meta.version,
    category: "region_list",
    kind: "choice",
    instructions:
      "Visual variant of the generated shadcn Badge (priority/status chips), from the real cva variant map of the upstream badge registry item.",
    criteria: Object.fromEntries(
      meta.badgeVariants.map((value) => [value, `badge variant: ${value}`]),
    ),
    defaultValue: "default",
    compilerSupported: true,
  });

  return options;
}

/** The shadcn `OptionAdapter` (snapshot-driven, offline-deterministic). */
export function createShadcnAdapter(meta: ShadcnMeta = SHADCN_SNAPSHOT_META): OptionAdapter {
  return {
    id: "shadcn",
    async extract(): Promise<UnifiedOption[]> {
      if (meta.axes === undefined) {
        throw new OrionError("shadcn adapter requires preset metadata.", {
          code: "CONFIG_INVALID",
        });
      }
      return extractShadcnOptions(meta);
    },
  };
}
