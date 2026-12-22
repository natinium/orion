import { describe, expect, it } from "vitest";
import {
  PRESET_DBS,
  PRESET_DEPLOYS,
  PRESET_FONTS,
  PRESET_MAX_PACKED_VALUE,
  PRESET_RADII,
  PRESET_STYLES,
  PRESET_THEMES,
  PRESET_TOTAL_COMBINATIONS,
  decodePreset,
  encodePreset,
} from "../preset";
import type { PresetSelection } from "../preset";

/** Enumerates every combination of the append-only preset dimensions. */
function allPresetSelections(): PresetSelection[] {
  const selections: PresetSelection[] = [];
  for (const db of PRESET_DBS) {
    for (const deploy of PRESET_DEPLOYS) {
      for (const style of PRESET_STYLES) {
        for (const theme of PRESET_THEMES) {
          for (const font of PRESET_FONTS) {
            for (const radius of PRESET_RADII) {
              selections.push({ db, deploy, font, radius, style, theme });
            }
          }
        }
      }
    }
  }
  return selections;
}

describe("preset packer", () => {
  it("round-trips every one of the 720 preset combinations", () => {
    const selections = allPresetSelections();
    expect(selections).toHaveLength(PRESET_TOTAL_COMBINATIONS);
    const encodings = new Set<string>();
    for (const selection of selections) {
      const encoded = encodePreset(selection);
      expect(encoded[0]).toBe("a");
      expect(decodePreset(encoded)).toEqual(selection);
      encodings.add(encoded);
    }
    // Encoding is bijective: 720 selections produce 720 distinct strings.
    expect(encodings.size).toBe(PRESET_TOTAL_COMBINATIONS);
  });

  it("stays strictly inside the 53-bit safe integer range", () => {
    expect(PRESET_TOTAL_COMBINATIONS).toBe(720);
    expect(PRESET_MAX_PACKED_VALUE).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(PRESET_MAX_PACKED_VALUE)).toBe(true);
    // Even the next-by-one overflow probe stays safe: packing arithmetic
    // (multiply + modulo) never relies on 32-bit bitwise operators.
    expect(Number.isSafeInteger(PRESET_MAX_PACKED_VALUE * 62 + 61)).toBe(true);
  });

  it("is deterministic: the zero selection encodes to the canonical a0", () => {
    const zero: PresetSelection = {
      db: "libsql",
      deploy: "vercel",
      font: "geist",
      radius: "md",
      style: "nova",
      theme: "neutral",
    };
    expect(encodePreset(zero)).toBe("a0");
    expect(decodePreset("a0")).toEqual(zero);
  });

  it("rejects corrupt presets with CONFIG_INVALID", () => {
    const invalid: string[] = [
      "",
      "a",
      "b0",
      "zz",
      "a!",
      "a@",
      "a ",
      "aZZ0",
      "aXXXXXX",
      "a0000000000000000000000000000000000000",
      "libsql-vercel",
    ];
    for (const preset of invalid) {
      expect(() => decodePreset(preset), `expected rejection of "${preset}"`).toThrowError(
        /not a valid Orion preset/,
      );
    }
    // The oversized-but-alphabetical payload decodes beyond the valid range.
    expect(() => decodePreset("aZZ0")).toThrowError(
      /not a valid packed preset value|preset version/,
    );
  });

  it("rejects unknown dimension values on encode", () => {
    expect(() =>
      encodePreset({
        db: "oracle" as PresetSelection["db"],
        deploy: "vercel",
        font: "geist",
        radius: "md",
        style: "nova",
        theme: "neutral",
      }),
    ).toThrowError(/unknown db value "oracle"/);
  });
});
