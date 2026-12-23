import type { CliIo } from "../io";

/**
 * Shared buffered-IO factory for CLI command tests. Captures both streams
 * verbatim so tests can assert the stdout/stderr contract exactly.
 */
export function makeIo(
  env: Record<string, string | undefined> = {},
  isTTY = false,
): CliIo & { err: () => string; out: () => string } {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  return {
    env,
    isTTY,
    stderr: (data: string): void => {
      errChunks.push(data);
    },
    stdout: (data: string): void => {
      outChunks.push(data);
    },
    err: (): string => errChunks.join(""),
    out: (): string => outChunks.join(""),
  };
}

/** Parses the `--json` success envelope from stdout. */
export function envelope<T extends Record<string, unknown>>(io: {
  out: () => string;
}): { command: string; data: T; ok: true } {
  return JSON.parse(io.out()) as { command: string; data: T; ok: true };
}
