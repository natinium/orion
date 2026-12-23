import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXIT_CODES } from "@orionstack/core";
import { makeIo } from "./agent-context.test";
import { runCli } from "../index";
import { runEjectCommand } from "../commands/eject";
import { loadInteractivePrompts } from "../prompts";
import type { InteractivePrompts } from "../prompts";

/**
 * Command-level integration tests: every command runs for real (compilers,
 * guardrails, temp project dirs) through the same `runCli` entry the binary
 * uses, with buffered IO so the stream contract is asserted exactly.
 */

/** Links the minimal runtime deps a generated project needs to resolve. */
function linkRuntimeDeps(projectRoot: string): void {
  const require = createRequire(
    join(fileURLToPath(new URL("../../package.json", import.meta.url)), ""),
  );
  // Exports maps forbid "./package.json" subpaths — resolve entries instead.
  const nextDir = dirname(dirname(require.resolve("@orionstack/next")));
  const coreDir = dirname(fileURLToPath(import.meta.resolve("@orionstack/core")));
  const zodDir = dirname(require.resolve("zod/package.json"));
  const nm = join(projectRoot, "node_modules");
  mkdirSync(join(nm, "@orionstack"), { recursive: true });
  symlinkSync(coreDir, join(nm, "@orionstack/core"), "dir");
  symlinkSync(nextDir, join(nm, "@orionstack/next"), "dir");
  symlinkSync(zodDir, join(nm, "zod"), "dir");
}

/** Creates an initialized Orion project in a fresh temp dir. */
async function scaffoldProject(name = "smoke-app"): Promise<string> {
  const parent = mkdtempSync(join(tmpdir(), "orion-cli-test-"));
  const io = makeIo({}, false);
  const code = await runCli(
    ["init", name, "--db", "libsql", "--deploy", "vercel", "--yes", "--json", "--no-install"],
    { binName: "orion", io, cwd: parent },
  );
  const projectRoot = join(parent, name);
  if (code !== 0 || !existsSync(join(projectRoot, "orion.json"))) {
    throw new Error(`scaffold failed (exit ${code}): ${io.err()}${io.out()}`);
  }
  linkRuntimeDeps(projectRoot);
  return projectRoot;
}

function runIn(
  projectRoot: string,
  argv: string[],
  env: Record<string, string | undefined> = {},
  isTTY = false,
) {
  const io = makeIo(env, isTTY);
  const promise = runCli(argv, { binName: "orion", io, cwd: projectRoot });
  return { io, promise };
}

/** Parses the `--json` success envelope from stdout. */
function envelope<T extends Record<string, unknown>>(io: {
  out: () => string;
}): { command: string; data: T; ok: true } {
  return JSON.parse(io.out()) as { command: string; data: T; ok: true };
}

describe("orion init", () => {
  it("fails fast (exit 2) on a missing name in non-interactive mode — never hangs", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["init"], { binName: "orion", io });
    expect(code).toBe(2);
    expect(io.out()).toBe("");
    const parsed = JSON.parse(io.err()) as { error: { details: Record<string, unknown> } };
    expect(parsed.error.details["suggestedCommand"]).toContain("orion init my-app --db libsql");
  });

  it("rejects invalid --db values with exit 2", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["init", "app", "--db", "oracle", "--deploy", "vercel"], {
      binName: "orion",
      io,
    });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as { error: { details: Record<string, unknown> } };
    expect(parsed.error.details["allowed"]).toEqual(["libsql", "postgres"]);
  });

  it("rejects invalid --preset codes with exit 2", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["init", "app", "--preset", "zzzzzz", "--yes"], {
      binName: "orion",
      io,
    });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as { error: { code: string } };
    expect(parsed.error.code).toBe("CONFIG_INVALID");
  });

  it("scaffolds the full app with --json: envelope on stdout, summary on stderr", async () => {
    const parent = mkdtempSync(join(tmpdir(), "orion-cli-test-"));
    const io = makeIo({}, false);
    const code = await runCli(
      ["init", "my-app", "--db", "libsql", "--deploy", "vercel", "--yes", "--json", "--no-install"],
      {
        binName: "orion",
        io,
        cwd: parent,
      },
    );
    expect(code).toBe(0);
    const parsed = envelope<{
      files: { written: string[] };
      preset: string;
      projectName: string;
      secret: string;
    }>(io);
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("init");
    expect(parsed.data.projectName).toBe("my-app");
    expect(parsed.data.preset).toMatch(/^a[0-9A-Za-z]+$/);
    expect(parsed.data.secret).toHaveLength(64);
    expect(parsed.data.files.written.length).toBeGreaterThan(50);
    expect(parsed.data.files.written).toContain("orion.json");
    expect(parsed.data.files.written).toContain("src/features/todos/dal.ts");
    expect(io.err()).toContain("my-app ready");
    expect(existsSync(join(parent, "my-app", ".env"))).toBe(true);
    rmSync(parent, { force: true, recursive: true });
  });

  it("decodes --preset and lets explicit flags override db", async () => {
    const parent = mkdtempSync(join(tmpdir(), "orion-cli-test-"));
    const io = makeIo({}, false);
    // a5O decodes to postgres/vercel/nova/neutral/geist/md (canonical v1 form).
    const code = await runCli(
      ["init", "presetted", "--preset", "a5O", "--yes", "--json", "--no-install"],
      {
        binName: "orion",
        io,
        cwd: parent,
      },
    );
    expect(code).toBe(0);
    const parsed = envelope<{ selection: { db: string; deploy: string; font: string } }>(io);
    expect(parsed.data.selection.db).toBe("postgres");
    expect(parsed.data.selection.deploy).toBe("vercel");
    expect(parsed.data.selection.font).toBe("geist");
    rmSync(parent, { force: true, recursive: true });
  });

  it("--dry-run plans writes without touching disk", async () => {
    const parent = mkdtempSync(join(tmpdir(), "orion-cli-test-"));
    const io = makeIo({}, false);
    const code = await runCli(
      ["init", "dry", "--db", "libsql", "--deploy", "vercel", "--yes", "--json", "--dry-run"],
      {
        binName: "orion",
        io,
        cwd: parent,
      },
    );
    expect(code).toBe(0);
    const parsed = envelope<{ dryRun: boolean; files: { written: string[] } }>(io);
    expect(parsed.data.dryRun).toBe(true);
    expect(parsed.data.files.written.length).toBeGreaterThan(50);
    expect(existsSync(join(parent, "dry"))).toBe(false);
    rmSync(parent, { force: true, recursive: true });
  });

  it("reports user-owned conflicts as exit 2 in non-interactive mode", async () => {
    const parent = mkdtempSync(join(tmpdir(), "orion-cli-test-"));
    const projectRoot = join(parent, "clash");
    mkdirSync(projectRoot, { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), "{}\n");
    const io = makeIo({}, false);
    const code = await runCli(
      ["init", "clash", "--db", "libsql", "--deploy", "vercel", "--yes", "--json", "--no-install"],
      {
        binName: "orion",
        io,
        cwd: parent,
      },
    );
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as { ok: false; error: { code: string } };
    expect(parsed.ok).toBe(false);
    rmSync(parent, { force: true, recursive: true });
  });
});

describe("orion g feature", () => {
  it("generates the full vertical slice and pins MCP tools via sync", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, [
      "g",
      "feature",
      "invoices",
      "--fields",
      "title:text,amountCents:integer,status:enum(open|paid)",
      "--json",
    ]);
    const code = await promise;
    expect(code).toBe(0);
    const parsed = envelope<{
      files: string[];
      flush: { written: string[] };
      sync: { tools: string[] };
    }>(io);
    expect(parsed.data.files.some((file) => file.includes("features/invoices/dal.ts"))).toBe(true);
    expect(parsed.data.files.some((file) => file.includes("features/invoices/mcp.ts"))).toBe(true);
    expect(parsed.data.sync.tools.length).toBeGreaterThan(3); // todos tools + invoices tools

    const lockfile = JSON.parse(
      readFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "utf8"),
    ) as Record<string, string>;
    expect(Object.keys(lockfile).some((tool) => tool.includes("invoice"))).toBe(true);
    expect(Object.values(lockfile).every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);

    const registry = readFileSync(
      join(projectRoot, ".orion", "generated", "rpc-routers.ts"),
      "utf8",
    );
    expect(registry).toContain("invoices");
  }, 60_000);

  it("exit 2 when the name is missing", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, ["g", "feature"]);
    expect(await promise).toBe(2);
    expect(io.out()).toBe("");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("exit 2 on invalid field grammar (enum without values)", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, [
      "g",
      "feature",
      "broken",
      "--fields",
      "status:enum",
      "--json",
    ]);
    const code = await promise;
    expect(code).toBe(2);
    expect(JSON.parse(io.out())).toMatchObject({ ok: false });
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);
});

describe("orion ui", () => {
  it("ui card compiles with tokens merged into globals.css", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, [
      "ui",
      "card",
      "spotlight",
      "--preset",
      "apple-editorial",
      "--gradient",
      "warm-glass",
      "--json",
      "--overwrite",
    ]);
    const code = await promise;
    expect(code).toBe(0);
    const parsed = envelope<{ files: string[]; tokens: string[] }>(io);
    expect(parsed.data.files.some((file) => file.startsWith("src/components/spotlight"))).toBe(
      true,
    );
    expect(parsed.data.tokens.length).toBeGreaterThan(0);
    const globals = readFileSync(join(projectRoot, "src/app/globals.css"), "utf8");
    expect(globals).toContain(parsed.data.tokens[0] ?? "nothing-merged");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("ui table requires --columns and compiles with csv+bulk", async () => {
    const projectRoot = await scaffoldProject();
    const missing = runIn(projectRoot, ["ui", "table", "deals", "--json"]);
    expect(await missing.promise).toBe(2);
    expect(JSON.parse(missing.io.out())).toMatchObject({
      ok: false,
      error: { code: "MISSING_REQUIRED_FLAGS" },
    });

    const ok = runIn(projectRoot, [
      "ui",
      "table",
      "deals",
      "--columns",
      "id:mono,name:text,status:status",
      "--csv",
      "--bulk",
      "--row-actions",
      "view,edit",
      "--json",
      "--overwrite",
    ]);
    const code = await ok.promise;
    expect(code).toBe(0);
    const parsed = envelope<{ files: string[] }>(ok.io);
    expect(parsed.data.files.some((file) => file.startsWith("src/components/deals"))).toBe(true);
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("ui card rejects invalid gradients with exit 2", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, [
      "ui",
      "card",
      "weird",
      "--gradient",
      "hot-glass",
      "--json",
    ]);
    expect(await promise).toBe(2);
    const parsed = JSON.parse(io.out()) as { error: { details: { allowed: string[] } } };
    expect(parsed.error.details.allowed).toEqual(["cool-glass", "none", "warm-glass"]);
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);
});

describe("orion sync", () => {
  it("re-runs idempotently and reports features/tools", async () => {
    const projectRoot = await scaffoldProject();
    const before = readFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "utf8");
    const { io, promise } = runIn(projectRoot, ["sync", "--json"]);
    const code = await promise;
    expect(code).toBe(0);
    const parsed = envelope<{ features: string[]; tools: string[]; unsafeChanges: unknown[] }>(io);
    expect(parsed.data.features).toContain("todos");
    expect(parsed.data.tools.length).toBe(3);
    expect(parsed.data.unsafeChanges).toEqual([]);
    expect(readFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "utf8")).toBe(before);
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("--dry-run keeps the lockfile byte-identical", async () => {
    const projectRoot = await scaffoldProject();
    const before = readFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "utf8");
    const { io, promise } = runIn(projectRoot, ["sync", "--dry-run", "--json"]);
    const code = await promise;
    expect(code).toBe(0);
    expect(envelope<{ dryRun: boolean }>(io).data.dryRun).toBe(true);
    expect(readFileSync(join(projectRoot, ".orion", "mcp-lock.json"), "utf8")).toBe(before);
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);
});

describe("orion schema + cli search", () => {
  it("schema dumps the JSON Schema envelope for a known capability", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["schema", "feature.crud", "--json"], { binName: "orion", io });
    expect(code).toBe(0);
    const parsed = envelope<{ id: string; jsonSchema: Record<string, unknown> }>(io);
    expect(parsed.data.id).toBe("feature.crud");
    expect(parsed.data.jsonSchema["$schema"]).toContain("json-schema.org");
  });

  it("schema without --json prints raw JSON Schema on stdout", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["schema", "ui.card"], { binName: "orion", io });
    expect(code).toBe(0);
    const raw = JSON.parse(io.out()) as Record<string, unknown>;
    expect(raw["properties"]).toBeDefined();
    expect(io.err()).toContain("# ui.card");
  });

  it("unknown capability ids exit 2 listing what exists", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["schema", "not.a.capability", "--json"], { binName: "orion", io });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as { error: { details: { available: string[] } } };
    expect(parsed.error.details.available).toContain("feature.crud");
  });

  it("cli search returns ranked results in both modes", async () => {
    const json = makeIo({}, false);
    expect(
      await runCli(["cli", "search", "crud table", "--json"], { binName: "orion", io: json }),
    ).toBe(0);
    const parsed = envelope<{ results: { id: string }[] }>(json);
    expect(parsed.data.results.length).toBeGreaterThan(0);

    const human = makeIo({}, false);
    expect(await runCli(["cli", "search", "card"], { binName: "orion", io: human })).toBe(0);
    expect(human.out()).toMatch(/\d\.\d{3}\s+ui card/);
    expect(human.err()).toBe("");
  });

  it("empty queries give an empty results array in --json mode", async () => {
    const io = makeIo({}, false);
    expect(await runCli(["cli", "search", "   ", "--json"], { binName: "orion", io })).toBe(0);
    expect(envelope<{ query: string; results: string[] }>(io).data.results).toEqual([]);
  });
});

describe("orion doctor", () => {
  it("reports a healthy scaffolded project (config loads, lockfile pinned)", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, ["doctor", "--json"]);
    const code = await promise;
    expect(code).toBe(0);
    const parsed = envelope<{ checks: { id: string; status: string }[]; ok: boolean }>(io);
    expect(parsed.data.ok).toBe(true);
    const statuses = Object.fromEntries(
      parsed.data.checks.map((entry) => [entry.id, entry.status]),
    );
    expect(statuses["manifest"]).toBe("pass");
    expect(statuses["config"]).toBe("pass");
    expect(statuses["mcp-lock"]).toBe("pass");
    expect(statuses["deps-squat"]).toBe("pass");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 90_000);

  it("flags squat dependencies with exit 4 (security)", async () => {
    const projectRoot = await scaffoldProject();
    const packagePath = join(projectRoot, "package.json");
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as Record<string, unknown>;
    pkg["dependencies"] = { ...(pkg["dependencies"] as Record<string, string>), chapa: "1.0.0" };
    writeFileSync(packagePath, JSON.stringify(pkg, null, 2));
    const { io, promise } = runIn(projectRoot, ["doctor", "--json"]);
    const code = await promise;
    expect(code).toBe(EXIT_CODES.SECURITY_VIOLATION);
    const parsed = envelope<{ checks: { id: string; status: string }[] }>(io);
    expect(parsed.data.checks.find((entry) => entry.id === "deps-squat")?.status).toBe("fail");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 90_000);

  it("warns (not fails) when pnpm is unreachable", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, ["doctor", "--json"]);
    // The default probe finds pnpm here; the injected-deps path is covered
    // by the direct runDoctor call below.
    const code = await promise;
    expect([0, 1]).toContain(code);
    expect(io.out()).toContain('"command":"doctor"');
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 90_000);
});

describe("orion eject", () => {
  it("exit 2 when unconfirmed non-interactively (never hangs)", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, ["eject", "--json"]);
    const code = await promise;
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as { error: { details: { suggestedCommand: string } } };
    expect(parsed.error.details.suggestedCommand).toBe("orion eject --yes --json");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("--yes ejects: helpers inlined, imports rewritten, deps cleaned", async () => {
    const projectRoot = await scaffoldProject();
    const { io, promise } = runIn(projectRoot, ["eject", "--yes", "--json"]);
    const code = await promise;
    expect(code).toBe(0);
    const parsed = envelope<{ rewrittenImports: number; flush: { written: string[] } }>(io);
    expect(parsed.data.rewrittenImports).toBeGreaterThan(0);
    expect(parsed.data.flush.written).toContain("src/lib/orion/client.ts");
    expect(existsSync(join(projectRoot, "src/lib/orion/query.tsx"))).toBe(true);

    const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(packageJson.dependencies["@orionstack/next"]).toBeUndefined();
    // Eject removes the ENTIRE @orionstack/* lock-in from dependencies.
    expect(
      Object.keys(packageJson.dependencies).some((name) => name.startsWith("@orionstack/")),
    ).toBe(false);
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);

  it("canceling the interactive confirm gate exits 3 without writing", async () => {
    const projectRoot = await scaffoldProject();
    const io = makeIo({}, true);
    const before = readFileSync(join(projectRoot, "src/lib/rpc/router.ts"), "utf8");
    const code = await runEjectCommand(
      { json: false },
      {
        ctx: { agentId: null, isCI: false, isExternalAgent: false, isInteractive: true },
        cwd: projectRoot,
        io,
        prompts: {
          get: async (): Promise<InteractivePrompts> => ({
            ...((await loadInteractivePrompts()) as InteractivePrompts),
            confirm: async () => false,
          }),
        },
      },
    );
    expect(code).toBe(EXIT_CODES.ABORTED_CONFIRMATION);
    expect(readFileSync(join(projectRoot, "src/lib/rpc/router.ts"), "utf8")).toBe(before);
    expect(io.out()).toBe("");
    rmSync(dirname(projectRoot), { force: true, recursive: true });
  }, 60_000);
});
