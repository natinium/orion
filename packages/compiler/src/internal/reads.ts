import { readFileSync } from "node:fs";

/** Safe filesystem read helpers (null instead of throwing). */

/** Reads a UTF-8 file, returning `null` when it cannot be read. */
export function readFileSyncSafe(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
