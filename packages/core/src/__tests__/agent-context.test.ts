import { describe, expect, it } from "vitest";
import { AGENT_DISCOVERY_HELP, AGENT_ENV_VARS, detectAgentContext } from "../utils/agent-context";

describe("detectAgentContext", () => {
  it("classifies a plain human terminal as interactive", () => {
    const info = detectAgentContext({}, true);
    expect(info).toEqual({
      agentId: null,
      isCI: false,
      isExternalAgent: false,
      isInteractive: true,
    });
  });

  it("marks a piped human shell as non-interactive but not an agent", () => {
    const info = detectAgentContext({}, false);
    expect(info.isInteractive).toBe(false);
    expect(info.isExternalAgent).toBe(false);
    expect(info.agentId).toBeNull();
  });

  it("detects every one of the 19 named harnesses plus the generic marker", () => {
    const expectedIds = [
      "claude-code",
      "codex",
      "opencode",
      "cursor",
      "gemini-cli",
      "antigravity",
      "amp",
      "warp",
      "crush",
      "goose",
      "cline",
      "qwen-code",
      "pi",
      "deepseek",
      "copilot-cli",
      "kiro",
      "junie",
      "auggie",
      "vscode-copilot",
      "generic-ai-agent",
    ];
    const tableIds = AGENT_ENV_VARS.map((harness) => harness.id);
    expect(tableIds).toEqual(expectedIds);

    // Every declared variable of every harness really triggers its own id.
    for (const harness of AGENT_ENV_VARS) {
      for (const variable of harness.vars) {
        const info = detectAgentContext({ [variable]: "1" }, true);
        expect(info.agentId).toBe(harness.id);
        expect(info.isExternalAgent).toBe(true);
        expect(info.isInteractive).toBe(false);
      }
    }
  });

  it("treats blank env values as absent", () => {
    const info = detectAgentContext({ CLAUDECODE: "", CURSOR_TRACE_ID: "   " }, true);
    expect(info.isExternalAgent).toBe(false);
    expect(info.isInteractive).toBe(true);
  });

  it("first harness in table order wins on collisions", () => {
    const info = detectAgentContext({ AI_AGENT: "1", CLAUDECODE: "1" }, false);
    expect(info.agentId).toBe("claude-code");
  });

  it("detects CI via the canonical CI variable spellings only", () => {
    expect(detectAgentContext({ CI: "true" }, true).isCI).toBe(true);
    expect(detectAgentContext({ CI: "1" }, true).isCI).toBe(true);
    expect(detectAgentContext({ CI: "false" }, true).isCI).toBe(false);
    expect(detectAgentContext({ CI: "0" }, true).isCI).toBe(false);
    expect(detectAgentContext({ CI: "true" }, true).isInteractive).toBe(false);
  });

  it("keeps CI and agent detection orthogonal", () => {
    const info = detectAgentContext({ CI: "true", CODEX_CLI: "1" }, false);
    expect(info.agentId).toBe("codex");
    expect(info.isCI).toBe(true);
    expect(info.isInteractive).toBe(false);
  });
});

describe("AGENT_DISCOVERY_HELP", () => {
  it("steers agents to the offline discovery commands", () => {
    expect(AGENT_DISCOVERY_HELP).toContain('orion cli search "<task>" --json');
    expect(AGENT_DISCOVERY_HELP).toContain("orion schema <capability-id> --json");
    expect(AGENT_DISCOVERY_HELP).toContain("Exit codes: 0 ok · 1 runtime");
    expect(AGENT_DISCOVERY_HELP).toContain("stdout ALWAYS carries one parseable envelope");
  });
});
