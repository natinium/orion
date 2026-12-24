import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "../index";
import { envelope, makeIo } from "./helpers";

/**
 * `orion` v3 command surface: init (clean base canvas), adapters sync,
 * cli search, schema, and the stream/exit-code contracts.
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

describe("orion init", () => {
  it(
    "fails fast (exit 2) on a missing name in non-interactive mode — never hangs",
    async () => {
      const io = makeIo({}, false);
      const code = await runCli(["init"], {
        binName: "orion",
        io,
        cwd: scratch("orion-init-missing-"),
      });
      expect(code).toBe(2);
      expect(JSON.parse(io.err())).toMatchObject({
        ok: false,
        error: { code: "MISSING_REQUIRED_FLAGS" },
      });
    },
    // "Never hangs" is about unbounded waiting, not about the default 5s:
    // the CLI command graph is ESM-loaded in-process, and under full
    // monorepo parallel test load that cold load alone can exceed 5s
    // (observed 7s with 8+ concurrent vitest workers). 30s still proves a
    // bounded fail-fast while removing the load-dependent flake.
    30_000,
  );

  it("scaffolds the clean base canvas with --json: envelope on stdout, summary on stderr", async () => {
    const cwd = scratch("orion-init-full-");
    const io = makeIo({}, false);
    const code = await runCli(["init", "smoke app", "--json", "--no-install"], {
      binName: "orion",
      io,
      cwd,
    });
    expect(code).toBe(0);
    const parsed = envelope<{
      files: { written: string[] };
      projectName: string;
    }>(io);
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("init");
    expect(parsed.data.projectName).toBe("smoke-app");
    expect(parsed.data.files.written).toContain("package.json");
    expect(parsed.data.files.written).toContain("AGENTS.md");
    expect(parsed.data.files.written).toContain("CLAUDE.md");
    expect(parsed.data.files.written).toContain("src/app/page.tsx");

    const packageJson = JSON.parse(
      readFileSync(join(cwd, "smoke-app", "package.json"), "utf8"),
    ) as { name: string; dependencies: Record<string, string> };
    expect(packageJson.name).toBe("smoke-app");
    // Zero Orion runtime lock-in, straight from the template.
    expect(JSON.stringify(packageJson)).not.toContain("@orionstack/");
    expect(io.err()).toContain("ready");
  });

  it("--dry-run plans writes without touching disk", async () => {
    const cwd = scratch("orion-init-dry-");
    const io = makeIo({}, false);
    const code = await runCli(["init", "dry-app", "--json", "--dry-run"], {
      binName: "orion",
      io,
      cwd,
    });
    expect(code).toBe(0);
    const parsed = envelope<{ dryRun: boolean; files: { written: string[] } }>(io);
    expect(parsed.data.dryRun).toBe(true);
    expect(parsed.data.files.written.length).toBeGreaterThan(0);
  });

  it("reports user-owned conflicts as exit 2 in non-interactive mode", async () => {
    const cwd = scratch("orion-init-conflict-");
    await runCli(["init", "conflict-app", "--json", "--no-install"], {
      binName: "orion",
      io: makeIo({}, false),
      cwd,
    });
    writeFileSync(
      join(cwd, "conflict-app", "src", "app", "page.tsx"),
      "# operator edited\n",
      "utf8",
    );
    const io = makeIo({}, false);
    const code = await runCli(["init", "conflict-app", "--json", "--no-install"], {
      binName: "orion",
      io,
      cwd,
    });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as {
      error: { code: string; details: { conflictingFiles: string[] } };
    };
    expect(parsed.error.code).toBe("MISSING_REQUIRED_FLAGS");
    expect(parsed.error.details.conflictingFiles).toContain("src/app/page.tsx");
  });
});

describe("orion adapters sync", () => {
  it("reflects real options from the adapters package root and writes .orion/options.json", async () => {
    // The adapters package's own node_modules carries the reflected devDeps.
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const io = makeIo({}, false);
    const code = await runCli(["adapters", "sync", "--json"], { binName: "orion", io, cwd });
    expect(code).toBe(0);
    const parsed = envelope<{ counts: Record<string, number>; total: number }>(io);
    expect(parsed.data.total).toBeGreaterThan(0);
    expect(Object.keys(parsed.data.counts)).toContain("shadcn");
    const written = JSON.parse(readFileSync(join(cwd, ".orion", "options.json"), "utf8")) as {
      options: { key: string }[];
    };
    expect(written.options.length).toBe(parsed.data.total);
  });
});

describe("orion cli search", () => {
  it("empty query succeeds with a valid empty envelope", async () => {
    const io = makeIo({}, false);
    const code = await runCli(["cli", "search", "--json"], {
      binName: "orion",
      io,
      cwd: process.cwd(),
    });
    expect(code).toBe(0);
    const parsed = envelope<{ hits: unknown[]; query: string }>(io);
    expect(parsed.data.query).toBe("");
    expect(parsed.data.hits).toEqual([]);
  });

  it("--limit clamps to a sane range and ranks real hits", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const io = makeIo({}, false);
    const code = await runCli(["cli", "search", "button variant", "--json", "--limit", "99"], {
      binName: "orion",
      io,
      cwd,
    });
    expect(code).toBe(0);
    const parsed = envelope<{ hits: { key: string }[] }>(io);
    expect(parsed.data.hits.length).toBeLessThanOrEqual(20);
    expect(parsed.data.hits[0]?.key).toBe("shadcn__button_variant");
  });

  it("human mode prints ranked lines on stderr", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const io = makeIo({}, false);
    const code = await runCli(["cli", "search", "radius"], { binName: "orion", io, cwd });
    expect(code).toBe(0);
    expect(io.out()).toBe("");
    expect(io.err()).toContain("shadcn__radius");
  });
});

describe("orion schema", () => {
  it("dumps the google + ai-sdk question shape for a valid key", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const io = makeIo({}, false);
    const code = await runCli(["schema", "shadcn__radius", "--json"], {
      binName: "orion",
      io,
      cwd,
    });
    expect(code).toBe(0);
    const parsed = envelope<{ google: { key: string; type: string } }>(io);
    expect(parsed.data.google.key).toBe("shadcn__radius");
    expect(parsed.data.google.type).toBe("choice");
  });

  it("unknown keys exit 2 pointing at the search command", async () => {
    const cwd = join(__dirname, "..", "..", "..", "..", "packages", "adapters");
    const io = makeIo({}, false);
    const code = await runCli(["schema", "not__a__key", "--json"], { binName: "orion", io, cwd });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.out()) as { error: { fixCommand: string } };
    expect(parsed.error.fixCommand).toContain("cli search");
  });
});
