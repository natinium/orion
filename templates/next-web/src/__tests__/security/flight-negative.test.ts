import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import nextConfig from "../../../next.config";
import { createTodoInputSchema, toggleTodoInputSchema } from "@/features/todos/schema";

/**
 * Adversarial RSC/Flight payload suite.
 *
 * Guards the server boundary the template ships with:
 * 1. Next.js >= 16.5.2 and React >= 19.3.1 (patched Server Function /
 *    Flight $-chunk handling floors).
 * 2. `cacheComponents` stays enabled so every dynamic boundary is explicit.
 * 3. Shared zod schemas reject `"-chunk injection, prototype pollution,
 *    deep-nesting DoS and Server-Function-ID forgeries before they reach a
 *    DAL or the database.
 */

function majorMinorPatch(version: string): [number, number, number] {
  const clean = version.replace(/^v/, "").split("-")[0] ?? "0.0.0";
  const [major = 0, minor = 0, patch = 0] = clean
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  return [major, minor, patch];
}

function versionAtLeast(actual: string, floor: [number, number, number]): boolean {
  const a = majorMinorPatch(actual);
  for (let index = 0; index < 3; index += 1) {
    const left = a[index] ?? 0;
    const right = floor[index] ?? 0;
    if (left !== right) {
      return left > right;
    }
  }
  return true;
}

function readInstalledVersion(pkg: string): string {
  // Resolve through the package's own node_modules (pnpm symlinks direct deps
  // there) instead of process.cwd() — the suite must pass whether vitest runs
  // from the template package dir or from the repo root projects runner.
  const manifest = JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, "../../../node_modules", pkg, "package.json"),
      "utf8",
    ),
  ) as { version: string };
  return manifest.version;
}

describe("patched runtime floors", () => {
  it("next >= 16.5.2 (Flight chunk-handling fixes)", () => {
    const version = readInstalledVersion("next");
    expect(versionAtLeast(version, [16, 5, 2])).toBe(true);
    expect(version).toBe("16.5.3");
  });

  it("react >= 19.3.1", () => {
    const version = readInstalledVersion("react");
    expect(versionAtLeast(version, [19, 3, 1])).toBe(true);
    expect(version).toBe("19.3.1");
  });

  it("cacheComponents stays enabled (explicit dynamic boundaries)", () => {
    expect(nextConfig.cacheComponents).toBe(true);
  });
});

describe("adversarial Flight-style payloads against shared schemas", () => {
  it("rejects $-chunk injection in the title field", () => {
    const payload = { title: { $: "F1", toString: { $: "F2" } } };
    expect(() => createTodoInputSchema.parse(payload)).toThrow();
  });

  it("rejects Flight chunk markers smuggled as separate object keys", () => {
    const payload = { title: "legit", $: { id: "F1", f: "1" } };
    const parsed = createTodoInputSchema.parse(payload) as { title: string };
    // zod strips the unknown `$` key; nothing structural survives.
    expect("$" in parsed).toBe(false);
    expect(parsed.title).toBe("legit");
  });

  it("strips Server-Function-ID forgeries (id key on create)", () => {
    const payload = { title: "legit", id: { $F: "1", id: "42" } };
    const parsed = createTodoInputSchema.parse(payload) as { title: string; id?: unknown };
    expect("id" in parsed).toBe(false);
    expect(parsed.title).toBe("legit");
  });

  it("never pollutes the prototype via __proto__ keys", () => {
    const raw = '{"title":"legit","__proto__":{"polluted":"yes"}}';
    const payload = JSON.parse(raw) as Record<string, unknown>;
    const parsed = createTodoInputSchema.parse(payload) as Record<string, unknown>;
    expect(parsed.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(parsed.title).toBe("legit");
  });

  it("rejects constructor-as-key injection", () => {
    const payload = { title: "legit", constructor: { prototype: { polluted: true } } };
    const parsed = createTodoInputSchema.parse(payload) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(parsed, "constructor")).toBe(false);
    expect(parsed.title).toBe("legit");
  });

  it("caps pathological deep-nesting / oversize titles", () => {
    expect(() => createTodoInputSchema.parse({ title: "A".repeat(400) })).toThrow();
    expect(() =>
      toggleTodoInputSchema.parse({ id: { nested: { deep: { deeper: ["x".repeat(500)] } } } }),
    ).toThrow();
  });

  it("treats chunk markers inside a string as inert text", () => {
    const sneaky = '{"title":"ok"}\n{"$":"F1"}';
    const parsed = createTodoInputSchema.parse({ title: sneaky }) as { title: string };
    expect(parsed.title).toBe(sneaky);
    expect(JSON.stringify(parsed)).not.toContain('"$":{');
  });
});
