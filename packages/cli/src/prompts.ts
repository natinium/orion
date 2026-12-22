/**
 * Interactive prompt layer. The default implementation wraps `@clack/prompts`
 * with `output: process.stderr` — the strict stream contract keeps stdout
 * exclusively for data — and every prompt is injectable so tests (and the
 * future `@orionstack/harness` TUI) can drive Orion without a TTY.
 */

import type { CliIo } from "./io";

/** A canceled prompt. */
type PromptCancel = null;

/** Injectable TTY prompt surface used by init / eject / conflict prompts. */
export interface InteractivePrompts {
  /** Yes/no question; `null` when the user canceled (Ctrl-C / ESC). */
  confirm(message: string, initialValue?: boolean): Promise<boolean | PromptCancel>;
  /** Single choice; `null` when canceled. */
  select<T extends string>(
    message: string,
    options: readonly { readonly label: string; readonly value: T }[],
    initialValue?: T,
  ): Promise<T | PromptCancel>;
  /** Free text; `null` when canceled. */
  text(message: string, initialValue?: string): Promise<string | PromptCancel>;
}

type ClackPromptsModule = typeof import("@clack/prompts");

/** Builds the clack-backed prompter (all output strictly on stderr). */
export function createClackPrompts(clack: ClackPromptsModule): InteractivePrompts {
  const output = process.stderr;
  const guard = async <T>(run: () => Promise<T | symbol>): Promise<T | PromptCancel> => {
    const result = await run();
    if (clack.isCancel(result)) {
      return null;
    }
    return result as T;
  };
  return {
    confirm: (message: string, initialValue = true) =>
      guard<boolean>(() =>
        clack.confirm({
          initialValue,
          message,
          output,
        }),
      ),
    select: <T extends string>(
      message: string,
      options: readonly { readonly label: string; readonly value: T }[],
      initialValue?: T,
    ) =>
      guard<T>(() =>
        clack.select<T>({
          initialValue,
          message,
          // clack's `Option<T>` is a conditional type that stays unresolved
          // under a bare generic — the cast keeps our structural shape.
          options: options.map((option) => ({
            label: option.label,
            value: option.value,
          })) as Parameters<typeof clack.select<T>>[0]["options"],
          output,
        }),
      ),
    text: (message: string, initialValue?: string) =>
      guard<string>(() =>
        clack.text({
          initialValue,
          message,
          output,
        }),
      ),
  };
}

/** Lazily imports clack only when an interactive flow actually needs it. */
export async function loadInteractivePrompts(): Promise<InteractivePrompts> {
  const clack = await import("@clack/prompts");
  return createClackPrompts(clack);
}

/**
 * Builds the guardrail conflict prompt: prints the unified diff to stderr,
 * then asks overwrite / skip / abort exactly like every Orion surface.
 */
export function createPromptOverwrite(
  prompts: InteractivePrompts,
  io: Pick<CliIo, "stderr">,
): (filePath: string, diffText: string) => Promise<"abort" | "overwrite" | "skip"> {
  return async (filePath, diffText) => {
    if (diffText.trim() !== "") {
      io.stderr(`\n── proposed diff: ${filePath} ──\n${diffText}\n`);
    }
    const decision = await prompts.select<"abort" | "overwrite" | "skip">(
      `Overwrite "${filePath}"?`,
      [
        { label: "Overwrite", value: "overwrite" },
        { label: "Skip this file", value: "skip" },
        { label: "Abort", value: "abort" },
      ],
      "overwrite",
    );
    if (decision === null) {
      // Ctrl-C on the conflict prompt means the same thing as "Abort".
      return "abort";
    }
    return decision;
  };
}
