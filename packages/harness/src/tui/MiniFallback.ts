import { EXIT_GOODBYE, HarnessKernel, ORION_VERSION } from "../kernel";
import type { KernelDeps, KernelEvent } from "../kernel";

/**
 * Mini fallback for terminals without raw-mode/alt-screen support (and for
 * `orion --mini`): a plain readline REPL over the same headless kernel the
 * Ink TUI drives. No raw mode, no ANSI dance — just prompt/answer loops.
 */

/** True when the Ink TUI can take raw-mode input on this terminal. */
export function supportsRawMode(): boolean {
  return process.stdin.isTTY === true && typeof process.stdin.setRawMode === "function";
}

/** Injectable IO so tests drive the loop on streams, not the real TTY. */
export interface MiniIo {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

/** Mini banner (crisper than the TUI banner — single column). */
export const MINI_BANNER = `Orion v${ORION_VERSION} — mini session (no raw-mode TUI)
Type a request ("create a postgres app named my-saas", "add feature invoices", "check") or /help.`;

/** Formats one kernel event for the mini transcript. */
export function formatMiniEvent(event: KernelEvent): string | null {
  switch (event.type) {
    case "user_message":
    case "question_requested":
    case "approval_requested":
      // The readline echo already shows the user's line; prompts answer inline.
      return null;
    case "assistant_message":
      return event.text;
    case "tool_started":
      return `▸ ${event.tool} — ${event.detail}`;
    case "tool_finished":
      return `${event.ok ? "✓" : "✗"} ${event.tool}: ${event.summary}`;
    case "decision_made":
      return `◆ ${event.detail} (${event.source}, tier ${event.tier})`;
    case "blueprint_ready":
      return `◇ blueprint: ${event.blueprint.kind} "${event.blueprint.name}" (${event.origin})`;
    case "mode_changed":
      return `mode → ${event.mode}`;
    case "error":
      return `! ${event.message}`;
  }
}

type ReadlineInterface = Awaited<
  ReturnType<typeof import("node:readline/promises").createInterface>
>;

/**
 * Line pump over a readline interface: answers arrive as `line` events and
 * are queued, so lines written to the input stream in one burst are never
 * lost between turns (readline/promises `question()` drops them).
 */
function createLinePump(
  rl: ReadlineInterface,
  onEof: () => void,
): { nextLine: () => Promise<string | null> } {
  const queue: string[] = [];
  let pending: ((value: string | null) => void) | undefined;
  let closed = false;
  rl.on("line", (line: string) => {
    if (pending !== undefined) {
      const resolve = pending;
      pending = undefined;
      resolve(line);
      return;
    }
    queue.push(line);
  });
  rl.on("close", () => {
    closed = true;
    if (pending !== undefined) {
      const resolve = pending;
      pending = undefined;
      resolve(queue.length > 0 ? (queue.shift() ?? null) : null);
    }
    onEof();
  });
  return {
    nextLine: () =>
      new Promise<string | null>((resolve) => {
        const queued = queue.shift();
        if (queued !== undefined) {
          resolve(queued);
          return;
        }
        if (closed) {
          resolve(null);
          return;
        }
        pending = resolve;
      }),
  };
}

/** Drains buffered events after each submit turn. */
function drainEvents(buffered: KernelEvent[], from: number, output: NodeJS.WritableStream): number {
  for (const event of buffered.slice(from)) {
    const formatted = formatMiniEvent(event);
    if (formatted !== null) {
      output.write(`${formatted}\n`);
    }
  }
  return buffered.length;
}

/**
 * Runs the REPL against a pre-built kernel (tests inject ask/approval stubs
 * and stream IO). Resolves once `/exit` or EOF ends the session.
 */
export async function runMiniLoop(
  kernel: HarnessKernel,
  io: MiniIo = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: io.input, output: io.output, terminal: false });
  await runLoopWithReadline(kernel, rl, io.output);
}

/** Shared loop body (readline already created by the caller). */
async function runLoopWithReadline(
  kernel: HarnessKernel,
  rl: ReadlineInterface,
  output: NodeJS.WritableStream,
  existingPump?: { nextLine: () => Promise<string | null> },
): Promise<void> {
  const buffered: KernelEvent[] = [];
  const onEvent = (event: KernelEvent): void => {
    buffered.push(event);
  };
  kernel.subscribe(onEvent);
  output.write(`${MINI_BANNER}\n`);
  const pump = existingPump ?? createLinePump(rl, () => {});
  try {
    let flushed = 0;
    while (!kernel.isDone()) {
      const line = await pump.nextLine();
      if (line === null) {
        break; // stdin closed (EOF)
      }
      await kernel.submit(line);
      flushed = drainEvents(buffered, flushed, output);
    }
  } finally {
    kernel.unsubscribe(onEvent);
    rl.close();
    // Same contract as the Ink TUI: the goodbye is the LAST line written,
    // after every transcript event has drained (no prompt row under it).
    output.write(`${EXIT_GOODBYE}\n`);
  }
}

/**
 * Creates the kernel with readline-bridged question/approval callbacks
 * (only when the caller did not provide explicit ones) and runs the loop.
 * Returns the kernel so embedders/tests can inspect the event log.
 */
export async function runMiniSession(
  deps: KernelDeps,
  io: MiniIo = { input: process.stdin, output: process.stdout },
): Promise<HarnessKernel> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: io.input, output: io.output, terminal: false });
  const pump = createLinePump(rl, () => {});
  const askQuestion =
    deps.askQuestion ??
    (async (question) => {
      const suffix =
        question.choices !== undefined && question.choices.length > 0
          ? ` (${question.choices.join("/")})`
          : question.defaultValue !== undefined
            ? ` [${question.defaultValue}]`
            : "";
      io.output.write(`${question.question}${suffix}\n`);
      const answer = (await pump.nextLine()) ?? "";
      const trimmed = answer.trim();
      return trimmed === "" ? (question.defaultValue ?? question.choices?.[0] ?? "") : trimmed;
    });
  const askApproval =
    deps.askApproval ??
    (async (approval) => {
      io.output.write(`allow ${approval.action}? [y/N] — ${approval.reason}\n`);
      const answer = ((await pump.nextLine()) ?? "").trim().toLowerCase();
      return answer === "y" || answer === "yes";
    });
  const kernel = new HarnessKernel({ ...deps, askApproval, askQuestion });
  await runLoopWithReadline(kernel, rl, io.output, pump);
  return kernel;
}

/** Launches the mini session (the `orion --mini` path). Exits cleanly. */
export async function launchMini(deps: KernelDeps): Promise<void> {
  await runMiniSession(deps);
  process.exitCode = 0;
}
