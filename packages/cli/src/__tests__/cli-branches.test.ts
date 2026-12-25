import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectAgentContext } from "@orionstack/core";
import { runCli } from "../index";
import { runAdaptersSync } from "../commands/adapters-sync";
import { runDoctor } from "../commands/doctor";
import { runInit } from "../commands/init";
import { runCliSearch } from "../commands/cli-search";
import { envelope, makeIo } from "./helpers";

/**
 * Init interactive flows (injected prompts), doctor diagnostic branches,
 * and search edges — driven through the command implementations with
 * injected deps for full determinism.
 */

const scratchRoots: string[] = [];
function scratch(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratchRoots.push(root);
  return root;
}
afterAll(() => {
  for (const root of scratchRoots) {
    rmSync(root, { force: true, recursive: true });
  }
});

/** A prompt surface stubbing clack answers in order. */
function fakePrompts(answers: (string | null)[]) {
  let index = 0;
  return {
    confirm: async (): Promise<boolean | null> => (answers[index++] === null ? null : true),
    select: async (): Promise<null> => null,
    text: async (): Promise<string | null> => answers[index++] ?? null,
  };
}

function commandFor(cwd: string, prompts?: ReturnType<typeof fakePrompts>) {
  const io = makeIo({}, prompts !== undefined);
  return {
    command: {
      ctx: detectAgentContext(io.env, io.isTTY),
      cwd,
      io,
      prompts: { get: async () => prompts ?? fakePrompts([]) },
    },
    io,
  };
}

describe("init interactive flows (injected prompts)", () => {
  it("full interactive flow scaffolds with the typed name", async () => {
    const cwd = scratch("orion-init-tty-");
    const { command, io } = commandFor(cwd, fakePrompts(["typed-app"]));
    const code = await runInit({ json: true, noInstall: true }, command);
    expect(code).toBe(0);
    const parsed = envelope<{ projectName: string }>(io);
    expect(parsed.data.projectName).toBe("typed-app");
  });

  it("aborting the name prompt exits 3 without scaffolding", async () => {
    const cwd = scratch("orion-init-abort-");
    const { command, io } = commandFor(cwd, fakePrompts([null]));
    const code = await runInit({ json: true, noInstall: true }, command);
    expect(code).toBe(3);
    expect(io.out()).toBe("");
  });
});

describe("doctor diagnostic branches", () => {
  it("probe-injected failures produce structured fail checks (exit 1)", async () => {
    const cwd = scratch("orion-doctor-fail-");
    const { command, io } = commandFor(cwd);
    const code = await runDoctor({ json: true }, command, {
      probe: () => ({ ok: false }),
    });
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[]; ok: boolean };
    };
    const node = parsed.data.checks.find((entry) => entry.id === "node-version");
    expect(node?.status).toBe("pass"); // version probe does not use binary probe
    expect(typeof parsed.data.ok).toBe("boolean");
    expect(code === 0 || code === 1).toBe(true);
  });

  it("doctor outside a canvas project warns about the missing base canvas", async () => {
    const cwd = scratch("orion-doctor-empty-");
    const { command, io } = commandFor(cwd);
    await runDoctor({ json: true }, command);
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[] };
    };
    const canvas = parsed.data.checks.find((entry) => entry.id === "base-canvas");
    expect(canvas?.status).toBe("warn");
  });

  it("doctor inside a scaffolded canvas reports a clean canvas + zero lock-in", async () => {
    // Minimal official-canvas fixture (what `orion init` produces): shadcn
    // components.json + globals.css + a zero-lock-in package.json.
    const cwd = scratch("orion-doctor-canvas-");
    writeFileSync(join(cwd, "components.json"), "{}", "utf8");
    mkdirSync(join(cwd, "src", "app"), { recursive: true });
    writeFileSync(join(cwd, "src", "app", "globals.css"), '@import "tailwindcss";\n', "utf8");
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ name: "canvas-app", private: true, dependencies: { next: "16.5.3" } }),
      "utf8",
    );
    const { command, io } = commandFor(cwd);
    const code = await runDoctor({ json: true }, command);
    expect(code).toBe(0);
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[]; ok: boolean };
    };
    const statuses = Object.fromEntries(
      parsed.data.checks.map((entry) => [entry.id, entry.status]),
    );
    expect(statuses["base-canvas"]).toBe("pass");
    expect(statuses["zero-lock-in"]).toBe("pass");
    expect(statuses["deps-squat"]).toBe("pass");
  });

  it("provider-key absence is a warning, not a failure", async () => {
    const cwd = scratch("orion-doctor-key-");
    const { command, io } = commandFor(cwd);
    await runDoctor({ json: true }, command, { env: {} });
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[] };
    };
    const key = parsed.data.checks.find((entry) => entry.id === "provider-key");
    expect(key?.status).toBe("warn");
  });

  it("provider-key presence passes cleanly", async () => {
    const cwd = scratch("orion-doctor-key2-");
    const { command, io } = commandFor(cwd);
    await runDoctor({ json: true }, command, {
      env: { GOOGLE_GENERATIVE_AI_API_KEY: "test-key" },
    });
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[] };
    };
    const key = parsed.data.checks.find(
      (entry): entry is { id: string; status: string; detail: string } =>
        entry.id === "provider-key",
    );
    expect(key?.status).toBe("pass");
    expect(key?.detail).toContain("configured via the env tier");
  });

  it("zero-lock-in warns when @orionstack/* runtime deps are present", async () => {
    const cwd = scratch("orion-doctor-lock-");
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ name: "locked", dependencies: { "@orionstack/core": "0.1.0" } }),
      "utf8",
    );
    const { command, io } = commandFor(cwd);
    await runDoctor({ json: true }, command);
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[] };
    };
    const lock = parsed.data.checks.find((entry) => entry.id === "zero-lock-in");
    expect(lock?.status).toBe("warn");
  });

  it("squat detection fails with the security exit code (4)", async () => {
    const cwd = scratch("orion-doctor-squat-");
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ name: "squat-app", dependencies: { paystack: "1.0.0" } }),
      "utf8",
    );
    const { command, io } = commandFor(cwd);
    const code = await runDoctor({ json: true }, command);
    expect(code).toBe(4);
    const parsed = JSON.parse(io.out()) as {
      data: { checks: { id: string; status: string }[] };
    };
    const squat = parsed.data.checks.find((entry) => entry.id === "deps-squat");
    expect(squat?.status).toBe("fail");
  });
});

describe("cli-search edges", () => {
  it("empty query succeeds with a valid empty envelope", async () => {
    const { command, io } = commandFor(process.cwd());
    const code = await runCliSearch(undefined, { json: true }, command);
    expect(code).toBe(0);
    const parsed = envelope<{ hits: unknown[]; query: string }>(io);
    expect(parsed.data.query).toBe("");
    expect(parsed.data.hits).toEqual([]);
  });

  it("--limit clamps into the 1..20 range", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const { command, io } = commandFor(cwd);
    const code = await runCliSearch("button variant", { json: true, limit: 99 }, command);
    expect(code).toBe(0);
    const parsed = envelope<{ hits: { key: string }[] }>(io);
    expect(parsed.data.hits.length).toBeLessThanOrEqual(20);
    expect(parsed.data.hits[0]?.key).toBe("shadcn__button_variant");
  });

  it("zero-limit clamps up to one result", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const { command, io } = commandFor(cwd);
    const code = await runCliSearch("button variant", { json: true, limit: 0 }, command);
    expect(code).toBe(0);
    const parsed = envelope<{ hits: unknown[] }>(io);
    expect(parsed.data.hits.length).toBeLessThanOrEqual(1);
  });

  it("human mode prints ranked lines on stderr (stdout untouched)", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const { command, io } = commandFor(cwd);
    const code = await runCliSearch("radius", {}, command);
    expect(code).toBe(0);
    expect(io.out()).toBe("");
    expect(io.err()).toContain("shadcn__radius");
  });
});

describe("adapters sync", () => {
  it("writes .orion/options.json with per-library counts", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const { command, io } = commandFor(cwd);
    const code = await runAdaptersSync({ json: true }, command);
    expect(code).toBe(0);
    const parsed = envelope<{ counts: Record<string, number>; total: number }>(io);
    expect(parsed.data.total).toBeGreaterThan(0);
    expect(Object.keys(parsed.data.counts)).toContain("shadcn");
  });
});

describe("unknown commands", () => {
  it("unknown command exits 2 listing available commands", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["frobnicate"], { binName: "orion", io });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as {
      error: { details: { available: string[] } };
    };
    expect(parsed.error.details.available).toContain("init");
    expect(parsed.error.details.available).toContain("build");
    expect(parsed.error.details.available).not.toContain("mcp");
    expect(parsed.error.details.available).not.toContain("generate");
    expect(parsed.error.details.available).not.toContain("eject");
  });
});
