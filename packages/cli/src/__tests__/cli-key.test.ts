import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectAgentContext } from "@orionstack/core";
import { makeIo } from "./helpers";
import { runKey } from "../commands/key";
import type { CommandContext } from "../command-context";

/**
 * `orion key` — BYOK keystore command surface: injected-reader set, byte-free
 * status, clean removal, provider validation, and the real-ping guard.
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-cli-key-"));
  roots.push(dir);
  return dir;
}

function commandFor(dir: string): { command: CommandContext; io: ReturnType<typeof makeIo> } {
  const io = makeIo({}, false);
  return {
    command: {
      ctx: detectAgentContext(io.env, io.isTTY),
      cwd: dir,
      io,
      prompts: { get: async () => undefined as never },
    },
    io,
  };
}

function keystoreDeps(dir: string, env: Record<string, string | undefined> = {}) {
  return { env, credentialsPath: join(dir, "orion", "credentials.json") };
}

/** Parses the LAST JSON envelope on stdout (the io buffer accumulates). */
function lastEnvelope<T extends Record<string, unknown>>(
  io: ReturnType<typeof makeIo>,
): {
  command: string;
  data: T;
  ok: true;
} {
  const lines = io
    .out()
    .split("\n")
    .filter((line) => line.trim() !== "");
  return JSON.parse(lines.at(-1) as string) as { command: string; data: T; ok: true };
}

describe("orion key status", () => {
  it("reports the unkeyed state with ok:true and zero key bytes", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    const code = await runKey("status", "google", { json: true }, command, keystoreDeps(dir));
    expect(code).toBe(0);
    const parsed = lastEnvelope<{
      ok: boolean;
      provider: string;
      configured: boolean;
      source: string;
    }>(io);
    expect(parsed.command).toBe("key.status");
    expect(parsed.data).toEqual({
      ok: true,
      provider: "google",
      configured: false,
      source: "none",
    });
    expect(JSON.stringify(parsed)).not.toContain("sk-");
  });

  it("reports the file tier after `key set`", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    await runKey("set", "google", { json: true }, command, {
      ...keystoreDeps(dir),
      readKey: async () => "sk-orion-test-key\n",
    });
    const code = await runKey("status", "google", { json: true }, command, keystoreDeps(dir));
    expect(code).toBe(0);
    const parsed = lastEnvelope<{ configured: boolean; source: string }>(io);
    expect(parsed.data).toEqual({ ok: true, provider: "google", configured: true, source: "file" });
    const stored = JSON.parse(
      readFileSync(join(dir, "orion", "credentials.json"), "utf8"),
    ) as Record<string, string>;
    expect(stored.google).toBe("sk-orion-test-key");
  });
});

describe("orion key set", () => {
  it("trims piped input and stores via the injected reader", async () => {
    const dir = scratch();
    const { command } = commandFor(dir);
    const code = await runKey("set", "google", {}, command, {
      ...keystoreDeps(dir),
      readKey: async () => "  padded-key  \n",
    });
    expect(code).toBe(0);
    const stored = JSON.parse(
      readFileSync(join(dir, "orion", "credentials.json"), "utf8"),
    ) as Record<string, string>;
    expect(stored.google).toBe("padded-key");
  });

  it("rejects empty input with exit 2", async () => {
    const dir = scratch();
    const { command } = commandFor(dir);
    await expect(
      runKey("set", "google", {}, command, {
        ...keystoreDeps(dir),
        readKey: async () => "   ",
      }),
    ).rejects.toMatchObject({ code: "MISSING_REQUIRED_FLAGS", exitCode: 2 });
  });
});

describe("orion key shorthand (apiKeyArg)", () => {
  it('stores `orion key "test-secret-value"` with zero reader ceremony', async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    // NO readKey injection — the argument itself is the key (shorthand UX).
    const code = await runKey("set", "google", { apiKeyArg: "test-secret-value" }, command, {
      ...keystoreDeps(dir),
    });
    expect(code).toBe(0);
    const stored = JSON.parse(
      readFileSync(join(dir, "orion", "credentials.json"), "utf8"),
    ) as Record<string, string>;
    expect(stored.google).toBe("test-secret-value");
    // Security note about shell history on stderr; raw bytes never echoed.
    expect(io.err()).toContain("shell history");
    expect(io.err()).not.toContain("test-secret-value");
    expect(io.out()).not.toContain("test-secret-value");
  });

  it("marks viaArgument in the JSON envelope and never leaks the bytes", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    const code = await runKey(
      "set",
      "google",
      { json: true, apiKeyArg: "sk-json-arg-secret-12345" },
      command,
      keystoreDeps(dir),
    );
    expect(code).toBe(0);
    const parsed = lastEnvelope<{ ok: boolean; viaArgument: boolean; source: string }>(io);
    expect(parsed.command).toBe("key.set");
    expect(parsed.data.viaArgument).toBe(true);
    expect(parsed.data.ok).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain("sk-json-arg-secret-12345");
  });

  it("omits viaArgument=false only when the reader supplied the key (explicit flag)", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    const code = await runKey("set", "google", { json: true }, command, {
      ...keystoreDeps(dir),
      readKey: async () => "reader-key",
    });
    expect(code).toBe(0);
    const parsed = lastEnvelope<{ viaArgument?: boolean }>(io);
    expect(parsed.data.viaArgument).toBe(false);
  });

  it("status --json after a shorthand set never leaks the stored secret", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    await runKey(
      "set",
      "google",
      { apiKeyArg: "sk-very-secret-abc12345" },
      command,
      keystoreDeps(dir),
    );
    const code = await runKey("status", "google", { json: true }, command, keystoreDeps(dir));
    expect(code).toBe(0);
    const everything = `${io.out()}${io.err()}`;
    expect(everything).not.toContain("sk-very-secret-abc12345");
    const parsed = lastEnvelope<{ configured: boolean; source: string }>(io);
    expect(parsed.data).toEqual({ ok: true, provider: "google", configured: true, source: "file" });
  });
});

describe("orion key remove", () => {
  it("removes the stored key and reports the empty state", async () => {
    const dir = scratch();
    const { command, io } = commandFor(dir);
    await runKey("set", "google", { json: true }, command, {
      ...keystoreDeps(dir),
      readKey: async () => "doomed",
    });
    const code = await runKey("remove", "google", { json: true }, command, keystoreDeps(dir));
    expect(code).toBe(0);
    const parsed = lastEnvelope<{ removed: boolean }>(io);
    expect(parsed.data.removed).toBe(true);
    const status = await runKey("status", "google", { json: true }, command, keystoreDeps(dir));
    expect(status).toBe(0);
  });
});

describe("provider validation", () => {
  it("rejects unknown providers with the available list", async () => {
    const dir = scratch();
    const { command } = commandFor(dir);
    await expect(
      runKey("status", "openai", { json: true }, command, keystoreDeps(dir)),
    ).rejects.toMatchObject({ code: "MISSING_REQUIRED_FLAGS" });
  });
});

describe("orion key test", () => {
  it("fails loudly (MISSING_API_KEY) when unkeyed — zero offline guessing", async () => {
    const dir = scratch();
    const { command } = commandFor(dir);
    const rejection = runKey("test", "google", { json: true }, command, keystoreDeps(dir));
    await expect(rejection).rejects.toMatchObject({
      code: "MISSING_API_KEY",
      fixCommand: "orion key set google",
      exitCode: 2,
    });
  });
});
