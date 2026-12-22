/**
 * Node engine floor helpers. Pure string parsing so both the CLI binary and
 * tests can probe versions without touching `process`.
 */

/** Runtime floor Orion requires on every surface. */
export const ORION_NODE_FLOOR: readonly [number, number, number] = [22, 12, 0];

/** Parses `"v24.23.0"` → `[24, 23, 0]`; missing segments default to `0`. */
export function parseNodeVersion(version: string): readonly [number, number, number] {
  const parts = version.replace(/^v/, "").split(".");
  const segment = (index: number): number => {
    const raw = parts[index];
    const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [segment(0), segment(1), segment(2)];
}

/** True when `version` is at least `floor` (component-wise). */
export function isNodeVersionAtLeast(
  version: string,
  floor: readonly [number, number, number],
): boolean {
  const actual = parseNodeVersion(version);
  for (let index = 0; index < 3; index += 1) {
    const actualPart = actual[index] ?? 0;
    const floorPart = floor[index] ?? 0;
    if (actualPart !== floorPart) {
      return actualPart > floorPart;
    }
  }
  return true;
}
