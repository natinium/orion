import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EXIT_CODES } from "@orionstack/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isContentSame } from "../guardrails/compare";
import { mergeEnvFile } from "../guardrails/env-merge";
import { flushVfsWithGuardrails } from "../guardrails/flush";
import { createVfs } from "../vfs";
import { assertSafeWritePath } from "../vfs";

describe("assertSafeWritePath", () => {
  let root = "";

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "orion-vfs-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "keep.txt"), "keep\n", "utf8");
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("accepts ordinary relative targets inside the root", () => {
    expect(() => assertSafeWritePath(root, "src/feature/dal.ts")).not.toThrow();
    expect(() => assertSafeWritePath(root, "./src/db/schema/orders.ts")).not.toThrow();
  });

  it("blocks `..` traversal like ../../etc/passwd", () => {
    expect(() => assertSafeWritePath(root, "../../etc/passwd")).toThrowError(/path traversal/);
    expect(() => assertSafeWritePath(root, "src/../../etc/passwd")).toThrowError(/path traversal/);
  });

  it("blocks absolute escapes and empty paths", () => {
    expect(() => assertSafeWritePath(root, "/etc/passwd")).toThrowError(/escapes the project root/);
    // Platform-independent sibling of the root (POSIX and Windows safe).
    const sibling = join(dirname(root), "orion-elsewhere", "x.ts");
    expect(() => assertSafeWritePath(root, sibling)).toThrowError(/escapes the project root/);
    expect(() => assertSafeWritePath(root, "")).toThrowError(/empty path/);
    expect(() => assertSafeWritePath(root, "   ")).toThrowError(/empty path/);
  });

  it("blocks writing through real-disk symlinks with PATH_VIOLATION", () => {
    const secretDir = mkdtempSync(join(tmpdir(), "orion-secret-"));
    writeFileSync(join(secretDir, "secret.txt"), "top-secret\n", "utf8");
    symlinkSync(secretDir, join(root, "link"));
    expect(() => assertSafeWritePath(root, "link/secret.txt")).toThrowError(/symlink/);
    try {
      assertSafeWritePath(root, "link/secret.txt");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("PATH_VIOLATION");
    }
    // Symlinked TARGET itself is also refused (even with no traversal).
    expect(() => assertSafeWritePath(root, "link")).toThrowError(/symlink/);
    rmSync(join(root, "link"));
    rmSync(secretDir, { force: true, recursive: true });
  });
});

describe("isContentSame", () => {
  it("ignores CRLF differences and trailing whitespace", () => {
    expect(isContentSame("const a = 1;\r\n", "const a = 1;\n")).toBe(true);
    expect(isContentSame("const a = 1;   \nconst b = 2;", "const a = 1;\nconst b = 2;")).toBe(true);
    expect(isContentSame("x\n", "x")).toBe(true);
    expect(isContentSame("x", "y")).toBe(false);
  });

  it("normalizes `@/` vs relative imports resolving to the same src module", () => {
    const withAlias = "import { a } from '@/lib/a';\nexport { a };\n";
    const withRelative = "import { a } from '../lib/a';\nexport { a };\n";
    expect(
      isContentSame(withAlias, withRelative, { filePath: "src/components/f.tsx", srcDir: "src" }),
    ).toBe(true);
  });

  it("still flags genuinely different content", () => {
    expect(
      isContentSame("import { a } from '@/lib/a';\n", "import { a } from '@/lib/b';\n", {
        filePath: "src/f.tsx",
        srcDir: "src",
      }),
    ).toBe(false);
  });
});

describe("mergeEnvFile", () => {
  it("preserves existing secrets and appends only missing keys", () => {
    const existing = [
      "# app env",
      "BETTER_AUTH_SECRET=do-not-touch-3f9a",
      "DATABASE_URL=file:./.data/app.db",
      "",
    ].join("\n");
    const incoming = [
      "DATABASE_URL=file:./.data/other.db",
      "BETTER_AUTH_SECRET=would-clobber",
      "ORION_MCP_RESOURCE_URI=http://localhost:3000/api/mcp",
    ].join("\n");

    const merged = mergeEnvFile(existing, incoming);
    expect(merged.addedKeys).toEqual(["ORION_MCP_RESOURCE_URI"]);
    expect(merged.content).toContain("BETTER_AUTH_SECRET=do-not-touch-3f9a");
    expect(merged.content).toContain("DATABASE_URL=file:./.data/app.db");
    expect(merged.content).toContain("ORION_MCP_RESOURCE_URI=http://localhost:3000/api/mcp");
    expect(merged.content.endsWith("\n")).toBe(true);
    expect(merged.content).not.toContain("would-clobber");
  });

  it("is a no-op when every incoming key already exists", () => {
    const existing = "A=1\n";
    const merged = mergeEnvFile(existing, "A=2\n");
    expect(merged.addedKeys).toEqual([]);
    expect(merged.content).toBe(existing);
  });

  it("handles empty existing files and export prefixes", () => {
    const merged = mergeEnvFile("", "export B=2\nC=3");
    expect(merged.addedKeys).toEqual(["B", "C"]);
    expect(merged.content).toContain("export B=2");
    expect(merged.content).toContain("C=3");
  });
});

describe("flushVfsWithGuardrails", () => {
  let root = "";

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "orion-flush-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "same.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(root, "src", "diff.ts"), "export const b = 1;\n", "utf8");
    writeFileSync(join(root, ".env"), "BETTER_AUTH_SECRET=existing-secret\n", "utf8");
    mkdirSync(join(root, ".orion", "generated"), { recursive: true });
    writeFileSync(join(root, ".orion", "generated", "mcp-registry.ts"), "old\n", "utf8");
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("dry-run touches zero disk files while reporting planned writes", async () => {
    const vfs = createVfs();
    vfs.writeFile("src/new.ts", "export const fresh = true;\n");
    vfs.writeFile("src/diff.ts", "export const b = 2;\n");
    vfs.writeFile(".env", "BETTER_AUTH_SECRET=existing-secret\nNEW_KEY=1\n");

    const markerBefore = readFileSync(join(root, "src", "diff.ts"), "utf8");
    const result = await flushVfsWithGuardrails({
      projectRoot: root,
      vfs,
      dryRun: true,
      isTTY: false,
    });

    expect(result.dryRun).toBe(true);
    expect(result.written).toEqual(["src/new.ts"]);
    expect(result.merged).toEqual([{ addedKeys: ["NEW_KEY"], path: ".env" }]);
    expect(result.skipped).toEqual([]);
    expect(result.conflicts.map((conflict) => conflict.path)).toEqual(["src/diff.ts"]);
    expect(result.conflicts[0]?.diff).toContain("---");
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe(markerBefore);
    expect(existsSync(join(root, "src", "new.ts"))).toBe(false);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("BETTER_AUTH_SECRET=existing-secret\n");
  });

  it("non-TTY conflicts abort before writing with exit code 2", async () => {
    const vfs = createVfs();
    vfs.writeFile("src/diff.ts", "export const b = 2;\n");

    const attempt = flushVfsWithGuardrails({ projectRoot: root, vfs, isTTY: false });
    await expect(attempt).rejects.toMatchObject({
      code: "MISSING_REQUIRED_FLAGS",
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    });
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe("export const b = 1;\n");
  });

  it("TTY prompt decisions route overwrite/skip/abort correctly", async () => {
    const vfs = createVfs();
    vfs.writeFile("src/diff.ts", "export const b = 2;\n");
    vfs.writeFile("src/other.ts", "export const c = 1;\n");

    // overwrite (src/other.ts is a NEW file → written; src/diff.ts conflicts → overwritten)
    const overwritten = await flushVfsWithGuardrails({
      isTTY: true,
      projectRoot: root,
      promptOverwrite: () => "overwrite",
      vfs,
    });
    expect(overwritten.updated).toEqual(["src/diff.ts"]);
    expect(overwritten.written).toEqual(["src/other.ts"]);
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe("export const b = 2;\n");

    // skip
    vfs.writeFile("src/diff.ts", "export const b = 3;\n");
    const skipped = await flushVfsWithGuardrails({
      isTTY: true,
      projectRoot: root,
      promptOverwrite: () => "skip",
      vfs,
    });
    expect(skipped.skipped).toContain("src/diff.ts");
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe("export const b = 2;\n");

    // abort
    vfs.writeFile("src/diff.ts", "export const b = 4;\n");
    const aborted = flushVfsWithGuardrails({
      isTTY: true,
      projectRoot: root,
      promptOverwrite: () => "abort",
      vfs,
    });
    await expect(aborted).rejects.toMatchObject({
      code: "ABORTED",
      exitCode: EXIT_CODES.ABORTED_CONFIRMATION,
    });
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe("export const b = 2;\n");
  });

  it("updates machine-owned files and merges env files on real writes", async () => {
    const vfs = createVfs();
    vfs.writeFile(".orion/generated/mcp-registry.ts", "new registry\n");
    vfs.writeFile(".env", "BETTER_AUTH_SECRET=existing-secret\nADDED_KEY=1\n");

    const result = await flushVfsWithGuardrails({ projectRoot: root, vfs, isTTY: false });

    expect(result.updated).toEqual([".orion/generated/mcp-registry.ts"]);
    expect(result.merged).toEqual([{ addedKeys: ["ADDED_KEY"], path: ".env" }]);
    expect(readFileSync(join(root, ".orion", "generated", "mcp-registry.ts"), "utf8")).toBe(
      "new registry\n",
    );
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(
      "BETTER_AUTH_SECRET=existing-secret\nADDED_KEY=1\n",
    );
  });

  it("diff mode implies dry-run and records unified diffs", async () => {
    const vfs = createVfs();
    vfs.writeFile("src/diff.ts", "export const b = 99;\n");
    const result = await flushVfsWithGuardrails({
      diff: true,
      projectRoot: root,
      isTTY: false,
      vfs,
    });
    expect(result.dryRun).toBe(true);
    expect(result.conflicts[0]?.diff).toContain("+++ b/src/diff.ts");
    expect(readFileSync(join(root, "src", "diff.ts"), "utf8")).toBe("export const b = 2;\n");
  });
});
