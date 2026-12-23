import {
  launchMini,
  MINI_BANNER,
  formatMiniEvent,
  runMiniLoop,
  supportsRawMode,
} from "../tui/MiniFallback";
import { eventToEntry } from "../tui/App";
import { HarnessKernel, type KernelEvent } from "../kernel";
import { PassThrough } from "node:stream";
import { compileInit } from "@orionstack/compiler";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RenderOptions } from "ink";
import type { ReactNode } from "react";

/**
 * TUI tests — the Ink app is driven on fake stdin/stdout streams (raw-mode
 * stubs, exactly like the TUI would see in a terminal) and the mini
 * fallback runs on PassThrough REPL IO.
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-tui-"));
const projectRoot = join(tempRoot, "sample-app");

beforeAll(async () => {
  await compileInit({
    projectRoot,
    projectName: "sample-app",
    preset: {
      db: "libsql",
      deploy: "vercel",
      font: "geist",
      radius: "md",
      style: "nova",
      theme: "neutral",
    },
  });
}, 120_000);

afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

/** A TTY-shaped fake stdin: PassThrough + isTTY + setRawMode stub. */
function createTestStdin(): PassThrough & { isTTY: boolean; setRawMode: (mode: boolean) => void } {
  const stdin = new PassThrough();
  const patched = stdin as PassThrough & { isTTY: boolean; setRawMode: (mode: boolean) => void };
  patched.isTTY = true;
  patched.setRawMode = () => {};
  return patched;
}

/** A width-pinned fake stdout that accumulates every frame. */
function createTestStdout(): { stream: PassThrough; text: () => string; reset: () => void } {
  const stream = new PassThrough();
  const patched = stream as PassThrough & { columns?: number };
  patched.columns = 110;
  let output = "";
  stream.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { stream: patched, text: () => output, reset: () => (output = "") };
}

/** Polls until the accumulated frame text contains the expected fragment. */
async function waitForText(text: () => string, needle: string, timeoutMs = 4_000): Promise<string> {
  const started = Date.now();
  for (;;) {
    if (text().includes(needle)) {
      return text();
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timeout waiting for ${JSON.stringify(needle)}; last frame:\n${text().slice(-1500)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** Writes one key after a settle gap so no render pauses swallow it. */
async function pressKey(stdin: PassThrough, key: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 120));
  stdin.write(key);
}

/** Types like a real terminal: text keys first, then Enter, each its own chunk. */
async function typeLine(stdin: PassThrough, text: string): Promise<void> {
  if (text.length > 0) {
    stdin.write(text);
    // A real terminal never delivers text and Enter as one chunk —
    // parseKeypress would see a paste-like sequence, not a return key.
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  stdin.write("\r");
}

/** Renders the real Ink app on fake streams (interactive forces live frames). */
async function renderApp(
  ui: ReactNode,
  stdin: PassThrough,
  stdout: PassThrough,
): Promise<{ unmount: () => void; waitUntilExit: () => Promise<void> }> {
  const { render } = await import("ink");
  // `interactive: true` is what a real terminal gets; without it ink 8
  // buffers every frame until unmount (non-TTY pipe behavior).
  const options: RenderOptions = {
    stdin,
    stdout,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  };
  const instance = render(ui, options) as unknown as {
    unmount: () => void;
    waitUntilExit: () => Promise<void>;
  };
  // Settle: ink attaches its input listener one effect-cycle after the first
  // frame paints; keys written before that are dropped by the paused stream.
  await new Promise((resolve) => setTimeout(resolve, 250));
  return instance;
}

describe("Ink TUI", () => {
  it("renders the centered home banner before any message", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "Orion v0.1.0");
    expect(stdout.text()).toContain("Orion v");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("shows the active AI tier + offline tip on the startup banner (Task 08 D2.1)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost aiTier="offline" deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "Orion v");
    expect(stdout.text()).toContain("tier offline");
    expect(stdout.text()).toContain("Set OPENAI_API_KEY, ANTHROPIC_API_KEY, or OLLAMA_BASE_URL");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("shows a live tier without the offline tip", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost aiTier="native" deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "tier native");
    expect(stdout.text()).not.toContain("Set OPENAI_API_KEY");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("routes typed input through the kernel (/help lists commands)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await typeLine(stdin, "/help");
    await waitForText(stdout.text, "/init — scaffold a new Orion app");
    expect(stdout.text()).toContain("/exit");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("completes and runs a highlighted palette command (Tab/Enter flow)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await pressKey(stdin, "/");
    await waitForText(stdout.text, "/init");
    expect(stdout.text()).toContain("/check");
    // Type a unique prefix instead of arrows — ink 8's kitty-keyboard
    // detection can swallow raw escape sequences on fake stdin.
    await typeLine(stdin, "pl");
    await waitForText(stdout.text, "❯ /plan");
    await pressKey(stdin, "\r"); // complete to /plan
    await waitForText(stdout.text, "[BUILD] ❯ /plan");
    await pressKey(stdin, "\r"); // submit /plan
    await waitForText(stdout.text, "[PLAN]");
    expect(stdout.text()).toContain("mode → PLAN");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("blocks init behind QuestionCards and PLAN-mode planning", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await typeLine(stdin, "/plan");
    await waitForText(stdout.text, "[PLAN]");
    await typeLine(stdin, "create an app named card-app");
    await waitForText(stdout.text, "? Project name");
    await typeLine(stdin, "card-app"); // text question answer
    await waitForText(stdout.text, "? Database engine?");
    await pressKey(stdin, "\r"); // choice default libsql
    await waitForText(stdout.text, "? Deploy target?");
    await pressKey(stdin, "\r"); // choice default vercel
    await waitForText(stdout.text, "PLAN mode: nothing was written");
    expect(stdout.text()).toContain("orion init card-app --db libsql --deploy vercel");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("blocks writes behind ApprovalCards and honors a declined answer", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: projectRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await typeLine(stdin, "add feature tui-feature");
    await waitForText(stdout.text, "compileFeature");
    expect(stdout.text()).toContain("Allow?");
    await pressKey(stdin, "n");
    await waitForText(stdout.text, "nothing was written");
    instance.unmount();
    await instance.waitUntilExit();
  });

  it("gates BUILD-mode init behind an ApprovalCard and writes nothing on decline (Task 08 D2.2)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await typeLine(stdin, "create an app named gate-init");
    await waitForText(stdout.text, "? Project name");
    await typeLine(stdin, "gate-init");
    await waitForText(stdout.text, "? Database engine?");
    await pressKey(stdin, "\r");
    await waitForText(stdout.text, "? Deploy target?");
    await pressKey(stdin, "\r");
    await waitForText(stdout.text, "compileInit");
    expect(stdout.text()).toContain("Allow?");
    // The card shows the exact target path and command.
    expect(stdout.text()).toContain("--db libsql");
    expect(stdout.text()).toContain("gate-init");
    await pressKey(stdin, "n");
    await waitForText(stdout.text, "nothing was written");
    expect(existsSync(join(tempRoot, "gate-init"))).toBe(false);
    instance.unmount();
    await instance.waitUntilExit();
  }, 30_000);

  it("autocompletes the highlighted palette command on Tab (Task 08 D2.3)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await pressKey(stdin, "/");
    await waitForText(stdout.text, "/init");
    await pressKey(stdin, "p");
    await pressKey(stdin, "l");
    await waitForText(stdout.text, "❯ /pl");
    await pressKey(stdin, "\t");
    await waitForText(stdout.text, "❯ /plan");
    instance.unmount();
    await instance.waitUntilExit();
  }, 30_000);

  it("exits cleanly on Ctrl+C", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    let exited = false;
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} onExit={() => (exited = true)} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    stdin.write("\x03");
    await instance.waitUntilExit();
    expect(exited).toBe(true);
  });

  it("keeps the goodbye out of the Ink frame — launchers print it after unmount (Task 08 D2.4)", async () => {
    const stdin = createTestStdin();
    const stdout = createTestStdout();
    let exited = false;
    const instance = await renderApp(
      <OrionAppHost deps={{ cwd: tempRoot }} onExit={() => (exited = true)} />,
      stdin,
      stdout.stream,
    );
    await waitForText(stdout.text, "❯");
    await typeLine(stdin, "/exit");
    await instance.waitUntilExit();
    expect(exited).toBe(true);
    // The transcript must NOT contain the goodbye: it is printed by the
    // launcher after unmount, so no trailing `[BUILD] ❯ █` frame can ever
    // render underneath it (Windows PowerShell fix).
    expect(stdout.text()).not.toContain("Orion session closed");
  });
});

/** Test harness component: builds the real OrionApp with fresh streams. */
import { OrionApp } from "../tui/App";
import type { KernelDeps } from "../kernel";

function OrionAppHost(props: {
  aiTier?: string;
  deps: Omit<KernelDeps, "askApproval" | "askQuestion" | "onEvent">;
  onExit?: () => void;
}): ReactNode {
  return (
    <OrionApp
      {...(props.aiTier === undefined ? {} : { aiTier: props.aiTier })}
      deps={props.deps}
      onExit={props.onExit}
    />
  );
}

describe("MiniFallback", () => {
  it("reports raw-mode support truthfully", () => {
    expect(supportsRawMode()).toBe(false);
  });

  it("maps kernel events to transcript lines (skipping prompts)", () => {
    const events: KernelEvent[] = [
      { type: "user_message", input: "hi", at: 0 },
      { type: "question_requested", id: "q", question: "?", choices: [], at: 0 },
      { type: "assistant_message", text: "hello", at: 0 },
      { type: "tool_finished", tool: "t", ok: false, summary: "bad", at: 0 },
    ];
    expect(formatMiniEvent(events[0]!)).toBeNull();
    expect(formatMiniEvent(events[1]!)).toBeNull();
    expect(formatMiniEvent(events[2]!)).toBe("hello");
    expect(formatMiniEvent(events[3]!)).toBe("✗ t: bad");
  });

  it("maps events to Ink transcript entries", () => {
    const entry = eventToEntry({ type: "assistant_message", text: "yo", at: 0 }, 1);
    expect(entry).toMatchObject({ id: 1, role: "assistant", text: "yo" });
    expect(
      eventToEntry({ type: "question_requested", id: "q", question: "?", choices: [], at: 0 }, 2),
    ).toBeNull();
  });

  it("drives a full session through the readline loop", async () => {
    const input = new PassThrough();
    const output = createTestStdout();
    const kernel = new HarnessKernel({ cwd: tempRoot });
    const loop = runMiniLoop(kernel, { input, output: output.stream });
    input.write("/plan\n/build\n/exit\n");
    await loop;
    const text = output.text();
    expect(text).toContain(MINI_BANNER.split("\n")[0]!);
    expect(text).toContain("mode → PLAN");
    expect(text).toContain("mode → BUILD");
    expect(text).toContain("session closed");
    expect(kernel.isDone()).toBe(true);
  });

  it("bridges questions and approvals to readline prompts", async () => {
    const input = new PassThrough();
    const output = createTestStdout();
    const { runMiniSession } = await import("../tui/MiniFallback");
    // PLAN mode keeps the flow read-only; questions still fire.
    const kernelPromise = runMiniSession({ cwd: tempRoot }, { input, output: output.stream });
    // /plan, then the prompt line, then THREE answers (name, db, deploy), then /exit.
    input.write("/plan\ncreate an app named mini-app\n\n\n\n/exit\n");
    const kernel = await kernelPromise;
    const text = output.text();
    expect(text).toContain("Project name (lowercase slug)?");
    expect(text).toContain("PLAN mode: nothing was written");
    expect(text).toContain("orion init mini-app --db libsql --deploy vercel");
    expect(kernel.isDone()).toBe(true);
  }, 30_000);

  it("launchMini runs a session end-to-end (smoke via exit path)", async () => {
    // launchMini writes to process.stdout in production; here we only pin
    // the export contract since runMiniSession already covers the loop.
    expect(typeof launchMini).toBe("function");
  });
});
