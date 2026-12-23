import { describe, expect, it } from "vitest";
import { isJsonRequested, missingFlags } from "../command-context";
import { emitFailure, formatOrionError, writeJsonData } from "../io";
import { OrionError, EXIT_CODES } from "@orionstack/core";
import { makeIo } from "./agent-context.test";
import { isNodeVersionAtLeast, parseNodeVersion } from "../version";
import { runCli } from "../index";

describe("stream contract: writeJsonData", () => {
  it("writes the ok envelope to stdout only", () => {
    const io = makeIo();
    writeJsonData(io, "sync", { features: ["todos"] });
    const parsed = JSON.parse(io.out()) as {
      command: string;
      data: { features: string[] };
      ok: boolean;
    };
    expect(parsed).toEqual({ command: "sync", data: { features: ["todos"] }, ok: true });
    expect(io.err()).toBe("");
  });

  it("writes NOTHING for null/undefined payloads (jq-safe empty stream)", () => {
    const io = makeIo();
    writeJsonData(io, "sync", null);
    writeJsonData(io, "sync", undefined);
    expect(io.out()).toBe("");
    expect(io.err()).toBe("");
  });

  it("never lets one trailing newline escape", () => {
    const io = makeIo();
    writeJsonData(io, "doctor", { ok: true });
    expect(io.out().endsWith("\n")).toBe(true);
    expect(io.out().split("\n")).toHaveLength(2);
  });
});

describe("stream contract: emitFailure", () => {
  const conflictError = new OrionError("3 files conflict", {
    code: "MISSING_REQUIRED_FLAGS",
    details: { conflicts: ["orion.json"] },
    exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    fixCommand: "orion sync --overwrite",
  });

  it("--json: envelope on stdout, human line on stderr (JSON.parse always works)", () => {
    const io = makeIo();
    const code = emitFailure(io, { error: conflictError, interactive: false, jsonRequested: true });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as {
      ok: false;
      error: { code: string; details: Record<string, unknown> };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe("MISSING_REQUIRED_FLAGS");
    expect(parsed.error.details).toEqual({ conflicts: ["orion.json"] });
    expect(io.err()).toContain("3 files conflict");
  });

  it("non-interactive without --json: envelope on stderr, stdout untouched", () => {
    const io = makeIo();
    const code = emitFailure(io, {
      error: conflictError,
      interactive: false,
      jsonRequested: false,
    });
    expect(code).toBe(2);
    expect(io.out()).toBe("");
    const parsed = JSON.parse(io.err()) as { ok: boolean };
    expect(parsed.ok).toBe(false);
  });

  it('external agent without --json also gets the stderr envelope (agents are never "interactive")', () => {
    const io = makeIo({ AI_AGENT: "1" }, true);
    // Agent detection forces isInteractive=false upstream — the CLI passes
    // that through, so the agent receives the machine envelope on stderr.
    const code = emitFailure(io, {
      error: conflictError,
      interactive: false,
      jsonRequested: false,
    });
    expect(code).toBe(2);
    expect(JSON.parse(io.err())).toMatchObject({ ok: false });
    expect(io.out()).toBe("");
  });

  it("interactive human gets a formatted diagnostic instead of JSON", () => {
    const io = makeIo({}, true);
    const code = emitFailure(io, { error: conflictError, interactive: true, jsonRequested: false });
    expect(code).toBe(2);
    expect(io.out()).toBe("");
    expect(io.err()).toContain("✗ 3 files conflict");
    expect(io.err()).toContain("code:");
    expect(io.err()).toContain("fix: orion sync --overwrite");
    expect(io.err()).not.toContain("{");
  });

  it("remaps default-exit CONFIG_INVALID to exit 2", () => {
    const io = makeIo();
    const code = emitFailure(io, {
      error: new OrionError("bad preset", { code: "CONFIG_INVALID" }),
      interactive: false,
      jsonRequested: false,
    });
    expect(code).toBe(2);
  });

  it("wraps unknown errors into INTERNAL_ERROR envelopes", () => {
    const io = makeIo();
    const code = emitFailure(io, {
      error: new Error("boom"),
      interactive: false,
      jsonRequested: true,
    });
    expect(code).toBe(1);
    const parsed = JSON.parse(io.out()) as { error: { code: string } };
    expect(parsed.error.code).toBe("INTERNAL_ERROR");
  });
});

describe("formatOrionError", () => {
  it("renders message, code, and fix hint", () => {
    const text = formatOrionError(
      new OrionError("Node too old", {
        code: "MISSING_REQUIRED_FLAGS",
        fixCommand: "nvm install 22",
      }),
    );
    expect(text).toContain("✗ Node too old");
    expect(text).toContain("code: MISSING_REQUIRED_FLAGS");
    expect(text).toContain("fix: nvm install 22");
  });
});

describe("bare-invocation semantics", () => {
  it("bare orion non-interactive exits 2 with a machine envelope", async () => {
    const io = makeIo({}, false);
    const code = await runCli([], { binName: "orion", io });
    expect(code).toBe(2);
    expect(io.out()).toBe("");
    const parsed = JSON.parse(io.err()) as {
      ok: false;
      error: { code: string; details: Record<string, unknown> };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe("MISSING_REQUIRED_FLAGS");
    expect(parsed.error.details).toMatchObject({ suggestedCommand: "orion --help" });
  });

  it("bare orion with --json puts the envelope on stdout", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["--json"], { binName: "orion", io });
    expect(code).toBe(2);
    expect(JSON.parse(io.out())).toMatchObject({
      ok: false,
      error: { code: "MISSING_REQUIRED_FLAGS" },
    });
    expect(io.err()).toContain("No command provided");
  });

  it("bare orion interactive launches the Ink TUI and exits 0", async () => {
    const io = makeIo({}, true);
    const launches: string[] = [];
    const code = await runCli([], {
      binName: "orion",
      io,
      harness: {
        startMini: async () => {
          launches.push("mini");
        },
        startMcp: async () => {
          launches.push("mcp");
        },
        startTui: async (deps) => {
          launches.push(deps.isExternalAgent ? "tui-agent" : "tui");
          expect(deps.cwd).toBeTypeOf("string");
        },
        supportsRawMode: () => true,
      },
    });
    expect(code).toBe(0);
    expect(launches).toEqual(["tui"]);
    expect(io.out()).toBe("");
  });

  it("orion --mini launches the readline mini session even non-TTY", async () => {
    const io = makeIo({}, false);
    const launches: string[] = [];
    const code = await runCli(["--mini"], {
      binName: "orion",
      io,
      harness: {
        startMini: async () => {
          launches.push("mini");
        },
        startMcp: async () => {
          launches.push("mcp");
        },
        startTui: async () => {
          launches.push("tui");
        },
      },
    });
    expect(code).toBe(0);
    expect(launches).toEqual(["mini"]);
  });

  it("orion mcp starts the stdio MCP server (lazy harness import)", async () => {
    const io = makeIo({}, false);
    const launches: string[] = [];
    const code = await runCli(["mcp"], {
      binName: "orion",
      io,
      harness: {
        startMini: async () => {
          launches.push("mini");
        },
        startMcp: async (cwd, version) => {
          launches.push(`mcp:${version}:${typeof cwd}`);
        },
        startTui: async () => {
          launches.push("tui");
        },
      },
    });
    expect(code).toBe(0);
    expect(launches).toEqual(["mcp:0.1.0:string"]);
  });

  it("orion --help lists the interactive session and mcp command", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["--help"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).toContain("mcp");
    expect(io.out()).toContain("Run the Orion MCP server over stdio");
  });

  it("orion --version prints the version to stdout and exits 0", async () => {
    const io = makeIo();
    const code = await runCli(["--version"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).toBe("0.1.0\n");
  });

  it("-v alias behaves identically", async () => {
    const io = makeIo();
    const code = await runCli(["-v"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out()).toBe("0.1.0\n");
  });
});

describe("create-orion routing", () => {
  it("routes bare create-orion to init (non-interactive fail-fast included)", async () => {
    const io = makeIo({}, false);
    const code = await runCli([], { binName: "create-orion", io });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as { error: { details: Record<string, unknown> } };
    expect(parsed.error.details["suggestedCommand"]).toContain("orion init my-app");
  }, 30_000);

  it("create-orion --help shows the init help", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["--help"], { binName: "create-orion", io });
    expect(code).toBe(0);
    expect(io.out()).toContain("Usage: create-orion init [options] [name]");
  });
});

describe("unknown commands", () => {
  it("unknown command exits 2 listing available commands", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["frobnicate"], { binName: "orion", io });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as { error: { message: string } };
    expect(parsed.error.message).toContain('Unknown command "frobnicate"');
  });

  it("unknown flag on a command maps to exit 2 via CommanderError", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["doctor", "--bogus-flag"], { binName: "orion", io });
    expect(code).toBe(2);
    expect(io.err()).toContain("--bogus-flag");
  });
});

describe("node version helpers", () => {
  it("parses versions with and without the v prefix", () => {
    expect(parseNodeVersion("v24.23.0")).toEqual([24, 23, 0]);
    expect(parseNodeVersion("22.12")).toEqual([22, 12, 0]);
    expect(parseNodeVersion("22")).toEqual([22, 0, 0]);
    expect(parseNodeVersion("x.y.z")).toEqual([0, 0, 0]);
  });

  it("compares against the 22.12.0 floor", () => {
    expect(isNodeVersionAtLeast("22.12.0", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("22.11.9", [22, 12, 0])).toBe(false);
    expect(isNodeVersionAtLeast("24.23.0", [22, 12, 0])).toBe(true);
    expect(isNodeVersionAtLeast("21.9.9", [22, 12, 0])).toBe(false);
    expect(isNodeVersionAtLeast("v26.0.0", [22, 12, 0])).toBe(true);
  });
});

describe("command-context helpers", () => {
  it("isJsonRequested reflects the --json flag only", () => {
    expect(isJsonRequested({ json: true })).toBe(true);
    expect(isJsonRequested({})).toBe(false);
    expect(isJsonRequested({ json: false })).toBe(false);
  });

  it("missingFlags builds exit-2 OrionErrors with suggestions", () => {
    const error = missingFlags("Need flags", { hint: 1 }, "orion fix-it");
    expect(error.exitCode).toBe(2);
    expect(error.fixCommand).toBe("orion fix-it");
    expect(error.details).toEqual({ hint: 1 });
  });
});
