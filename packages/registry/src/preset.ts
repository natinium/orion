import { OrionError } from "@orionstack/core";

/**
 * Base62 preset packer — version-prefixed, append-only, 53-bit safe.
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │ APPEND-ONLY CONTRACT (v1, version char `a`)                             │
 * │ 1. NEVER reorder, rename, or delete entries in the dimension arrays      │
 * │    below. Appended values MUST go at the END of an array.               │
 * │ 2. Existing encodings keep decoding identically because old strings     │
 * │    only ever reference the lower indices they were written with.        │
 * │ 3. New dimension arrays (or re-sizing that would shift an existing      │
 * │    dimension) MUST ship as a NEW version char (`b`, `c`, ...) and keep  │
 * │    the old decoder forever.                                             │
 * │ 4. Encoding uses integer multiplication and modulo ONLY — never 32-bit  │
 * │    bitwise operators, which silently corrupt values >= 2^31.            │
 * │ 5. Every packed value MUST satisfy `Number.isSafeInteger` (< 2^53);     │
 * │    the decode path rejects anything outside the valid range.            │
 * └─────────────────────────────────────────────────────────────────────────┘
 */

/** Version character for the v1 preset layout. */
const PRESET_VERSION_V1 = "a" as const;

/** Ordered preset dimensions (append-only — see contract above). */
export const PRESET_DBS = ["libsql", "postgres"] as const;
export const PRESET_DEPLOYS = ["vercel", "docker"] as const;
export const PRESET_STYLES = ["nova", "vega", "maia", "lyra", "mira"] as const;
export const PRESET_THEMES = ["neutral", "zinc", "slate"] as const;
export const PRESET_FONTS = ["geist", "inter-tight", "mono"] as const;
export const PRESET_RADII = ["md", "lg", "xl", "2xl"] as const;

/** Base62 alphabet (digit-first so numeric-looking ids stay stable). */
const BASE62_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ" as const;

export type PresetDb = (typeof PRESET_DBS)[number];
export type PresetDeploy = (typeof PRESET_DEPLOYS)[number];
export type PresetStyle = (typeof PRESET_STYLES)[number];
export type PresetTheme = (typeof PRESET_THEMES)[number];
export type PresetFont = (typeof PRESET_FONTS)[number];
export type PresetRadius = (typeof PRESET_RADII)[number];

/** One fully-specified preset selection across all six dimensions. */
export interface PresetSelection {
  readonly db: PresetDb;
  readonly deploy: PresetDeploy;
  readonly font: PresetFont;
  readonly radius: PresetRadius;
  readonly style: PresetStyle;
  readonly theme: PresetTheme;
}

/** Total representable combinations (2·2·5·3·3·4 = 720). */
export const PRESET_TOTAL_COMBINATIONS =
  PRESET_DBS.length *
  PRESET_DEPLOYS.length *
  PRESET_STYLES.length *
  PRESET_THEMES.length *
  PRESET_FONTS.length *
  PRESET_RADII.length;

/** Largest packed value produced by {@link encodePreset}. */
export const PRESET_MAX_PACKED_VALUE = PRESET_TOTAL_COMBINATIONS - 1;

/** The fixed v1 dimension packing order (least-significant dimension last). */
const DIMENSION_SIZES = [
  PRESET_DBS.length,
  PRESET_DEPLOYS.length,
  PRESET_STYLES.length,
  PRESET_THEMES.length,
  PRESET_FONTS.length,
  PRESET_RADII.length,
] as const;

function invalidPreset(preset: string, reason: string): OrionError {
  return new OrionError(`Preset "${preset}" is not a valid Orion preset: ${reason}`, {
    code: "CONFIG_INVALID",
    details: { preset, reason },
    fixCommand: "Pick a preset from `orion init --help` (e.g. --preset a0).",
  });
}

function encodeBase62(value: number): string {
  let remaining = value;
  let encoded = "";
  do {
    encoded = BASE62_ALPHABET[remaining % 62] + encoded;
    remaining = Math.floor(remaining / 62);
  } while (remaining > 0);
  return encoded;
}

function decodeBase62(encoded: string): number {
  let decoded = 0;
  for (const char of encoded) {
    const digit = BASE62_ALPHABET.indexOf(char);
    if (digit === -1) {
      return -1;
    }
    decoded = decoded * 62 + digit;
    if (!Number.isSafeInteger(decoded)) {
      return -1;
    }
  }
  return decoded;
}

/**
 * Encodes a full preset selection into its compact base62 form (version
 * prefix `a` + packed dimensions). Deterministic and stable under the
 * append-only contract above.
 */
export function encodePreset(selection: PresetSelection): string {
  const values = [
    selection.db,
    selection.deploy,
    selection.style,
    selection.theme,
    selection.font,
    selection.radius,
  ];
  const dimensions = [
    PRESET_DBS,
    PRESET_DEPLOYS,
    PRESET_STYLES,
    PRESET_THEMES,
    PRESET_FONTS,
    PRESET_RADII,
  ];
  const labels = ["db", "deploy", "style", "theme", "font", "radius"] as const;

  let packed = 0;
  for (const [index, value] of values.entries()) {
    const dimension = dimensions[index];
    if (!dimension) {
      throw invalidPreset("", `internal dimension mismatch at index ${index}`);
    }
    const label = labels[index] ?? "dimension";
    const position = dimension.indexOf(value as never);
    if (position === -1) {
      throw invalidPreset(
        encodePresetLooseLabel(label),
        `unknown ${label} value "${String(value)}"`,
      );
    }
    packed = packed * DIMENSION_SIZES[index]! + position;
  }

  if (!Number.isSafeInteger(packed)) {
    throw invalidPreset("", "packed value exceeds the 53-bit safe integer range");
  }
  return PRESET_VERSION_V1 + encodeBase62(packed);
}

function encodePresetLooseLabel(label: string): string {
  return `--${label}`;
}

/**
 * Decodes a version-prefixed base62 preset string back into its selection.
 * Any unknown version, non-alphabet character, out-of-range value, or
 * unknown dimension entry throws `CONFIG_INVALID` — corrupt presets never
 * degrade silently.
 */
export function decodePreset(preset: string): PresetSelection {
  if (typeof preset !== "string" || preset.length < 2) {
    throw invalidPreset(String(preset), "too short to carry a version and payload");
  }
  const version = preset[0];
  const payload = preset.slice(1);
  if (version !== PRESET_VERSION_V1) {
    throw invalidPreset(preset, `unknown preset version "${String(version)}"`);
  }

  const packed = decodeBase62(payload);
  if (packed < 0 || packed > PRESET_MAX_PACKED_VALUE) {
    throw invalidPreset(preset, "payload is not a valid packed preset value");
  }
  // Canonical form only: `a000…` is not a legal spelling of `a0`.
  if (encodeBase62(packed) !== payload) {
    throw invalidPreset(preset, "payload is not the canonical encoding of a preset value");
  }

  // Unpack in reverse dimension order (least-significant dimension last).
  const positions: number[] = [0, 0, 0, 0, 0, 0];
  let remaining = packed;
  for (let index = DIMENSION_SIZES.length - 1; index >= 0; index -= 1) {
    const size = DIMENSION_SIZES[index]!;
    positions[index] = remaining % size;
    remaining = Math.floor(remaining / size);
  }

  const dimensions = [
    PRESET_DBS,
    PRESET_DEPLOYS,
    PRESET_STYLES,
    PRESET_THEMES,
    PRESET_FONTS,
    PRESET_RADII,
  ];
  const [db, deploy, style, theme, font, radius] = dimensions.map((dimension, index) => {
    const value = dimension[positions[index]!];
    if (value === undefined) {
      throw invalidPreset(
        preset,
        `decoded position ${positions[index]} is not a valid dimension entry`,
      );
    }
    return value;
  });

  return {
    db: db as PresetDb,
    deploy: deploy as PresetDeploy,
    font: font as PresetFont,
    radius: radius as PresetRadius,
    style: style as PresetStyle,
    theme: theme as PresetTheme,
  };
}
