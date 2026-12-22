import { AGENT_DISCOVERY_HELP, detectAgentContext } from "@orionstack/core";
import { describe, expect, it } from "vitest";
import { runCli } from "../index";
import { createProcessIo } from "../io";
import type { CliIo } from "../io";

/** Buffered IO factory capturing both streams verbatim. */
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

describe("agent-context re-export surface", () => {
  it("re-exports the pure detector through the CLI's core dependency", () => {
    const info = detectAgentContext({ CLAUDECODE: "1" }, false);
    expect(info.agentId).toBe("claude-code");
    expect(info.isExternalAgent).toBe(true);
  });

  it("keeps createProcessIo bound to real streams", () => {
    const io = createProcessIo();
    expect(typeof io.stdout).toBe("function");
    expect(typeof io.stderr).toBe("function");
    expect(io.env["PATH"]).toBeDefined();
    expect(typeof io.isTTY).toBe("boolean");
  });
});

describe("AGENT_DISCOVERY_HELP injection", () => {
  it("prepends the discovery protocol to --help for detected agents", async () => {
    const io = makeIo({ CLAUDECODE: "1" }, false);
    const code = await runCli(["--help"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).toContain("ORION AGENT DISCOVERY PROTOCOL");
    expect(io.out()).toContain('orion cli search "<task>" --json');
    expect(io.out()).toContain("init [options] [name]");
  });

  it("injects the protocol into per-command help too", async () => {
    const io = makeIo({ CURSOR_TRACE_ID: "trace-1" }, false);
    const code = await runCli(["init", "--help"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).toContain(AGENT_DISCOVERY_HELP.slice(0, 40));
    expect(io.out()).toContain("--preset <code>");
  });

  it("keeps help clean for human terminals", async () => {
    const io = makeIo({}, true);
    const code = await runCli(["--help"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).not.toContain("AGENT DISCOVERY");
    expect(io.out()).toContain("Usage:");
  });
});
