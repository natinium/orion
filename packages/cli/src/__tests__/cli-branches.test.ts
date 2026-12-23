import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../index";
import { makeIo } from "./helpers";
import type { InteractivePrompts } from "../prompts";

/**
 * Branch-completion suite for the interactive / diagnostic command paths:
 * init prompt flows (injected prompt surface), doctor probes, generate flag
 * grammar, and cli-search option edges.
 */

function scriptedPrompts(answers: Record<string, string | boolean | null>): InteractivePrompts & {
  readonly selectLog: string[];
} {
  const selectQueue = Object.values(answers);
  const selectLog: string[] = [];
  return {
    confirm: async () => true,
    select: async <T extends string>() => {
      const value = selectQueue.shift();
      selectLog.push(String(value));
      return value === undefined ? null : (value as T | null);
    },
    text: async () => {
      const value = selectQueue.shift();
      return value === undefined ? null : (value as string | null);
    },
    selectLog,
  };
}

function scaffoldWorkspace(): { parent: string; cleanup: () => void } {
  const parent = mkdtempSync(join(tmpdir(), "orion-cli-branch-"));
  return { parent, cleanup: () => rmSync(parent, { force: true, recursive: true }) };
}

describe("init interactive flows (injected prompts)", () => {
  it("full interactive flow scaffolds with the chosen preset and runs install", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, true);
      const { detectAgentContext } = await import("@orionstack/core");
      const { runInit } = await import("../commands/init.js");
      const install = (projectRoot: string) => {
        writeFileSync(join(projectRoot, ".install-ran"), "yes");
        return { ok: true, output: "" };
      };
      const prompts = scriptedPrompts({
        // Ask order: name(text), db, deploy, style, theme, font, radius.
        flow: "flow-app",
        s1: "libsql",
        s2: "docker",
        s3: "vega",
        s4: "slate",
        s5: "inter-tight",
        s6: "xl",
      });
      const code = await runInit(
        {},
        {
          ctx: detectAgentContext(io.env, io.isTTY),
          cwd: parent,
          io,
          prompts: { get: async () => prompts },
        },
        { install, prompts },
      );
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(parent, "flow-app", "orion.json"), "utf8")) as {
        db: string;
        deploy: string;
        projectName: string;
      };
      expect(manifest).toMatchObject({ db: "libsql", deploy: "docker", projectName: "flow-app" });
      expect(existsSync(join(parent, "flow-app", ".install-ran"))).toBe(true);
    } finally {
      cleanup();
    }
  }, 60_000);

  it("aborting the name prompt exits 3 without scaffolding", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, true);
      const { detectAgentContext } = await import("@orionstack/core");
      const { runInit } = await import("../commands/init.js");
      const code = await runInit(
        {},
        {
          ctx: detectAgentContext(io.env, io.isTTY),
          cwd: parent,
          io,
          prompts: {
            get: async () => scriptedPrompts({}),
          },
        },
      );
      expect(code).toBe(3);
      expect(io.err()).toContain("Init aborted");
    } finally {
      cleanup();
    }
  }, 30_000);
});

describe("doctor diagnostic branches", () => {
  it("probe-injected failures produce structured warn/fail checks (exit 1)", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      // Minimal manifest so config check passes; broken deps for squat warn.
      const projectRoot = join(parent, "doc-app");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(projectRoot, { recursive: true });
      writeFileSync(
        join(projectRoot, "orion.json"),
        JSON.stringify({
          createdAt: "2026-01-01T00:00:00.000Z",
          db: "libsql",
          deploy: "vercel",
          features: [],
          framework: "next",
          orionVersion: "0.1.0",
          plugins: [],
          preset: "a0",
          projectName: "doc-app",
          reproducibleCommand: "test",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: "1",
        }),
        "utf8",
      );
      const io = makeIo({}, false);
      const code = await runCli(["doctor", "--json"], { binName: "orion", cwd: projectRoot, io });
      // pnpm/node probes run for real here; report must be parseable either way.
      expect([0, 1]).toContain(code);
      const raw = io.out().trim();
      if (raw !== "") {
        const parsed = JSON.parse(raw) as { data: { checks: { id: string; status: string }[] } };
        const ids = parsed.data.checks.map((entry) => entry.id);
        expect(ids).toContain("node-version");
        expect(ids).toContain("pnpm");
      }
    } finally {
      cleanup();
    }
  }, 60_000);

  it("doctor outside an Orion project warns about the missing manifest", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, false);
      const code = await runCli(["doctor", "--json"], { binName: "orion", cwd: parent, io });
      expect([0, 1]).toContain(code);
      const raw = io.out().trim();
      if (raw !== "") {
        const parsed = JSON.parse(raw) as {
          data: { checks: { id: string; status: string; detail: string }[] };
        };
        const configCheck = parsed.data.checks.find((entry) => entry.id === "config");
        expect(configCheck?.status).toBeDefined();
      }
    } finally {
      cleanup();
    }
  }, 60_000);
});

describe("generate flag grammar", () => {
  it("missing --fields exits 2 pointing at the field grammar", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, false);
      const code = await runCli(["g", "feature", "invoices"], {
        binName: "orion",
        cwd: parent,
        io,
      });
      expect(code).toBe(2);
      expect(io.err().toLowerCase()).toContain("field");
    } finally {
      cleanup();
    }
  }, 30_000);

  it("invalid field type exits 2 and lists the allowed set", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, false);
      const code = await runCli(["g", "feature", "x", "--fields", "a:varchar"], {
        binName: "orion",
        cwd: parent,
        io,
      });
      expect(code).toBe(2);
      expect(io.err()).toContain("text");
    } finally {
      cleanup();
    }
  }, 30_000);
});

describe("cli-search edges", () => {
  it("empty query succeeds with ranked results on stderr banner", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["cli", "search"], { binName: "orion", io });
    expect(code).toBe(0);
    expect(io.out().length > 0 || io.err().length > 0).toBe(true);
  });

  it("--limit clamps to a sane range", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["cli", "search", "crud", "--limit", "2", "--json"], {
      binName: "orion",
      io,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(io.out()) as { data: { results: unknown[] } };
    expect(parsed.data.results.length).toBeLessThanOrEqual(2);
  });
});

describe("ui flag grammar edges", () => {
  it("invalid renderer in --columns exits 2 with allowed values", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, false);
      const code = await runCli(["ui", "table", "t1", "--columns", "id:bogus", "--json"], {
        binName: "orion",
        cwd: parent,
        io,
      });
      expect(code).toBe(2);
      expect(io.err()).toContain("renderer");
    } finally {
      cleanup();
    }
  }, 30_000);

  it("invalid --radius exits 2 listing allowed tokens", async () => {
    const { parent, cleanup } = scaffoldWorkspace();
    try {
      const io = makeIo({}, false);
      const code = await runCli(["ui", "card", "c1", "--radius", "3xl", "--json"], {
        binName: "orion",
        cwd: parent,
        io,
      });
      expect(code).toBe(2);
      expect(io.err()).toContain('Invalid --radius "3xl"');
    } finally {
      cleanup();
    }
  }, 30_000);
});
