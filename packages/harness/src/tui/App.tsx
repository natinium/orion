import { Box, Text, render, useApp, useInput } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EXIT_GOODBYE,
  HarnessKernel,
  ORION_VERSION,
  type KernelApproval,
  type KernelDeps,
  type KernelEvent,
  type KernelMode,
  type KernelQuestion,
} from "../kernel";
import { ApprovalCard, QuestionCard } from "./InteractiveCards";
import { clampPaletteIndex, filterSlashCommands, SlashPalette } from "./SlashPalette";

/**
 * Pure-JS Ink terminal UI for Orion: centered home → docked session,
 * `/` command palette, blocking Question/Approval cards, live spinner,
 * and Plan/Build mode switching. 100% JavaScript (no native FFI).
 */

/** `ORION` block-letter banner (renders on the centered home screen). */
const ORION_BANNER: readonly string[] = [
  "  ___  ___ ____  ___  _   _ ",
  " / _ \\/ __|  _ \\/ _ \\| \\ | |",
  "| | | \\__ \\ |_) | | | |  \\| |",
  "| |_| |/ __|  _ <| |_| | |\\  |",
  " \\___/|____/_| \\_\\\\___/|_| \\_|",
];

/** Tip shown under the banner when no live AI tier is available. */
const OFFLINE_TIP = "Set OPENAI_API_KEY, ANTHROPIC_API_KEY, or OLLAMA_BASE_URL for live AI routing";

/** One transcript line. */
export interface TranscriptEntry {
  readonly id: number;
  readonly role: "assistant" | "blueprint" | "decision" | "error" | "mode" | "tool" | "user";
  readonly text: string;
}

/** Bridges kernel events into transcript entries (questions/approvals excluded). */
export function eventToEntry(event: KernelEvent, id: number): TranscriptEntry | null {
  switch (event.type) {
    case "user_message":
      return { id, role: "user", text: event.input };
    case "assistant_message":
      return { id, role: "assistant", text: event.text };
    case "tool_started":
      return { id, role: "tool", text: `▸ ${event.tool} — ${event.detail}` };
    case "tool_finished":
      return { id, role: "tool", text: `${event.ok ? "✓" : "✗"} ${event.tool}: ${event.summary}` };
    case "decision_made":
      return {
        id,
        role: "decision",
        text: `◆ ${event.detail} (${event.source}, tier ${event.tier})`,
      };
    case "blueprint_ready":
      return {
        id,
        role: "blueprint",
        text: `◇ blueprint: ${event.blueprint.kind} "${event.blueprint.name}" (${event.origin})`,
      };
    case "mode_changed":
      return { id, role: "mode", text: `mode → ${event.mode}` };
    case "error":
      return {
        id,
        role: "error",
        text: `! ${event.message}${event.code === undefined ? "" : ` (${event.code})`}`,
      };
    default:
      return null;
  }
}

/** Minimal blinking spinner (no extra dependency). */
function Spinner({
  active,
  label,
}: {
  readonly active: boolean;
  readonly label?: string;
}): React.ReactElement | null {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const timer = setInterval(() => {
      setFrame((value) => (value + 1) % frames.length);
    }, 80);
    return () => {
      clearInterval(timer);
    };
  }, [active, frames.length]);
  if (!active) {
    return null;
  }
  return (
    <Text color="cyan">
      {frames[frame]} {label ?? "orion is working…"}
    </Text>
  );
}

/** OrionApp props. */
export interface OrionAppProps {
  /** Kernel injectables (models, cwd, external-agent flag). */
  readonly deps: Omit<KernelDeps, "askApproval" | "askQuestion" | "onEvent">;
  /** Active AI tier from the 3-tier resolver (banner status; absent = offline). */
  readonly aiTier?: string;
  /** Called when the session should end (— /exit or Ctrl+C). */
  readonly onExit?: () => void;
}

/** Full-screen (inline) Orion TUI application. */
export function OrionApp({ deps, aiTier, onExit }: OrionAppProps): React.ReactElement {
  const { exit } = useApp();
  const [messages, setMessages] = useState<TranscriptEntry[]>([]);
  const [mode, setMode] = useState<KernelMode>("BUILD");
  const [busy, setBusy] = useState(0);
  const [busyTool, setBusyTool] = useState<string | undefined>(undefined);
  const [pendingQuestion, setPendingQuestion] = useState<{
    question: KernelQuestion;
    resolve: (value: string) => void;
  } | null>(null);
  const [pendingApproval, setPendingApproval] = useState<{
    approval: KernelApproval;
    resolve: (value: boolean) => void;
  } | null>(null);
  const [input, setInput] = useState("");
  const [paletteIndex, setPaletteIndex] = useState(0);
  const idRef = useRef(0);
  const busyRef = useRef(0);
  // Ref mirrors keep the key handler correct when ink dispatches several
  // keypresses from one data chunk (React state would be stale mid-batch).
  const inputRef = useRef("");
  const paletteIndexRef = useRef(0);
  const updateInput = useCallback((next: string) => {
    inputRef.current = next;
    setInput(next);
  }, []);
  const updatePaletteIndex = useCallback((next: number) => {
    paletteIndexRef.current = next;
    setPaletteIndex(next);
  }, []);

  const pushEntry = useCallback((entry: TranscriptEntry | null) => {
    if (entry === null) {
      return;
    }
    setMessages((current) => [...current, entry]);
  }, []);

  const kernelRef = useRef<HarnessKernel | null>(null);
  if (kernelRef.current === null) {
    kernelRef.current = new HarnessKernel({
      ...deps,
      askApproval: (approval) =>
        new Promise<boolean>((resolve) => {
          setPendingApproval({ approval, resolve });
        }),
      askQuestion: (question) =>
        new Promise<string>((resolve) => {
          setPendingQuestion({ question, resolve });
        }),
      onEvent: (event) => {
        if (event.type === "tool_started") {
          busyRef.current += 1;
          setBusy(busyRef.current);
          setBusyTool(event.tool);
        }
        if (event.type === "tool_finished") {
          busyRef.current = Math.max(busyRef.current - 1, 0);
          setBusy(busyRef.current);
          if (busyRef.current === 0) {
            setBusyTool(undefined);
          }
        }
        pushEntry(eventToEntry(event, (idRef.current += 1)));
      },
    });
  }
  const kernel = kernelRef.current;

  // Closing paints one last frame WITHOUT the prompt row, then unmounts.
  // This is the Windows PowerShell fix (Task 08 D2.4): the exit banner is
  // printed by the launcher AFTER unmount, so no `[BUILD] ❯ █` frame can
  // ever survive underneath it.
  const [closing, setClosing] = useState(false);
  const finishSession = useCallback(() => {
    setClosing(true);
  }, []);
  useEffect(() => {
    if (!closing) {
      return undefined;
    }
    onExit?.();
    exit();
    return undefined;
  }, [closing, exit, onExit]);

  useInput(
    (value, key) => {
      if (key.ctrl && value === "c") {
        finishSession();
        return;
      }
      const currentInput = inputRef.current;
      if (key.tab && currentInput.startsWith("/")) {
        // With the palette open Tab autocompletes the highlighted command;
        // only with the palette closed does Tab toggle Plan/Build.
        const items = filterSlashCommands(currentInput);
        const highlighted =
          items[Math.min(paletteIndexRef.current, Math.max(items.length - 1, 0))]?.command;
        if (highlighted !== undefined) {
          updateInput(highlighted);
        }
        return;
      }
      if (key.tab) {
        const next = kernel.getMode() === "PLAN" ? "BUILD" : "PLAN";
        kernel.setMode(next);
        setMode(next);
        return;
      }
      const paletteOpen = currentInput.startsWith("/");
      if (paletteOpen && (key.upArrow || key.downArrow)) {
        updatePaletteIndex(
          clampPaletteIndex(paletteIndexRef.current + (key.upArrow ? -1 : 1), currentInput),
        );
        return;
      }
      if (key.return) {
        const trimmed = currentInput.trim();
        if (trimmed === "") {
          return;
        }
        updateInput("");
        updatePaletteIndex(0);
        if (paletteOpen) {
          const items = filterSlashCommands(trimmed);
          const highlighted =
            items[Math.min(paletteIndexRef.current, Math.max(items.length - 1, 0))]?.command;
          if (highlighted !== undefined && highlighted !== trimmed) {
            // First Enter autocompletes the highlighted command.
            updateInput(highlighted);
            return;
          }
        }
        void kernel.submit(trimmed).then(() => {
          setMode(kernel.getMode());
          if (kernel.isDone()) {
            finishSession();
          }
        });
        return;
      }
      if (key.backspace || key.delete) {
        updateInput(currentInput.slice(0, -1));
        updatePaletteIndex(0);
        return;
      }
      if (value.length > 0 && !key.ctrl && !key.meta) {
        updateInput(currentInput + value);
        updatePaletteIndex(0);
      }
    },
    { isActive: pendingQuestion === null && pendingApproval === null && !closing },
  );

  const paletteVisible =
    input.startsWith("/") && pendingQuestion === null && pendingApproval === null && !closing;

  return (
    <Box flexDirection="column" height="100%">
      {messages.length === 0 ? (
        <Box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1}>
          <Box flexDirection="column" alignItems="center">
            {ORION_BANNER.map((line) => (
              <Text key={line} color="cyan" bold>
                {line}
              </Text>
            ))}
            <Text> </Text>
            <Text bold>Orion v{ORION_VERSION}</Text>
            <Text dimColor>deterministic full-stack TypeScript, in your terminal</Text>
            <Text> </Text>
            <Text color={aiTier === undefined || aiTier === "offline" ? "yellow" : "green"}>
              tier {aiTier ?? "offline"}
            </Text>
            {aiTier === undefined || aiTier === "offline" ? (
              <Text dimColor>{OFFLINE_TIP}</Text>
            ) : null}
            <Text> </Text>
            <Text dimColor>Tab Plan/Build · / commands · /exit quits</Text>
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column" flexGrow={1}>
          {messages.map((message) => (
            <Box key={message.id} flexDirection="column">
              <MessageLine entry={message} />
            </Box>
          ))}
        </Box>
      )}

      {!closing ? (
        <Box flexDirection="column">
          <Spinner
            active={busy > 0 && pendingQuestion === null && pendingApproval === null}
            label={busyTool === undefined ? undefined : `${busyTool} — compiling…`}
          />
          {pendingApproval !== null ? (
            <ApprovalCard
              approval={pendingApproval.approval}
              onAnswer={(yes) => {
                const resolve = pendingApproval.resolve;
                setPendingApproval(null);
                resolve(yes);
              }}
            />
          ) : null}
          {pendingQuestion !== null ? (
            <QuestionCard
              question={pendingQuestion.question}
              onAnswer={(answer) => {
                const resolve = pendingQuestion.resolve;
                setPendingQuestion(null);
                resolve(answer);
              }}
            />
          ) : null}
          {paletteVisible ? <SlashPalette query={input} activeIndex={paletteIndex} /> : null}
          <Box>
            <Text color={mode === "PLAN" ? "yellow" : "green"}>[{mode}]</Text>
            <Text> </Text>
            <Text bold>❯</Text>
            <Text> {input}</Text>
            {pendingQuestion === null && pendingApproval === null ? <Text dimColor>█</Text> : null}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}

/** Renders one transcript line with role styling. */
function MessageLine({ entry }: { readonly entry: TranscriptEntry }): React.ReactElement {
  switch (entry.role) {
    case "user":
      return (
        <Text>
          <Text bold color="green">
            ❯
          </Text>{" "}
          {entry.text}
        </Text>
      );
    case "assistant":
      return (
        <Box flexDirection="column">
          {entry.text.split("\n").map((line, index) => (
            <Text key={`${entry.id}:${index}`}>{line}</Text>
          ))}
        </Box>
      );
    case "tool":
      return <Text dimColor>{entry.text}</Text>;
    case "decision":
      return <Text color="magenta">{entry.text}</Text>;
    case "blueprint":
      return <Text color="cyan">{entry.text}</Text>;
    case "mode":
      return <Text color="yellow">{entry.text}</Text>;
    case "error":
      return <Text color="red">{entry.text}</Text>;
  }
}

/** Launch options for {@link launchTui}. */
export interface TuiLaunchOptions {
  /** Kernel injectables (models, cwd, external-agent flag). */
  readonly deps: Omit<KernelDeps, "askApproval" | "askQuestion" | "onEvent">;
}

/** Resolves the active AI tier for the banner (never throws — offline fallback). */
async function resolveBannerTier(
  deps: Omit<KernelDeps, "askApproval" | "askQuestion" | "onEvent">,
): Promise<string> {
  try {
    const { resolveDecisionModel } = await import("@orionstack/ai");
    const resolution = await resolveDecisionModel({
      ...(deps.decisionModel === undefined ? {} : { explicitModel: deps.decisionModel }),
      ...(deps.env === undefined ? {} : { env: deps.env }),
    });
    return resolution.tier;
  } catch {
    return "offline";
  }
}

/**
 * Renders the Ink TUI against the real stdout/stdin and resolves on exit
 * with a clean exit code of 0 (— /exit or Ctrl+C). The goodbye line prints
 * AFTER the frame unmounts so it is always the last thing on screen.
 */
export async function launchTui(options: TuiLaunchOptions): Promise<void> {
  const aiTier = await resolveBannerTier(options.deps);
  const instance = render(<OrionApp aiTier={aiTier} deps={options.deps} />);
  await instance.waitUntilExit();
  process.stdout.write(`${EXIT_GOODBYE}\n`);
  process.exitCode = 0;
}
