import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ExtensionPackRegistry, nextjsFactExtractor, nextjsPack } from "../packs";

/**
 * Task 12B STEP 3 — the ExtensionPack registry + the built-in nextjs
 * fact extractor (perception -> ContextFacts mapping, both repo shapes).
 */

const tempRoot = mkdtempSync(join(tmpdir(), "orion-packs-"));
afterAll(() => {
  rmSync(tempRoot, { force: true, recursive: true });
});

describe("ExtensionPackRegistry + nextjs-pack (Task 12B STEP 3)", () => {
  it("registers/unregisters packs and merges their actions", () => {
    const registry = new ExtensionPackRegistry();
    registry.register(nextjsPack);
    expect(registry.packIds()).toContain("orion-nextjs");
    const actions = registry.allActions();
    expect(actions.length).toBe(8);
    // A second pack contributes its own actions; unregister removes them.
    registry.register({
      id: "custom",
      version: "1.0.0",
      actions: [
        {
          id: "custom.action",
          branch: "quality_verify",
          description: "custom",
          execute: async () => ({ ok: true, summary: "" }),
        },
      ],
    });
    expect(registry.allActions().some((action) => action.id === "custom.action")).toBe(true);
    registry.unregister("custom");
    expect(registry.allActions().some((action) => action.id === "custom.action")).toBe(false);
    expect(registry.packIds()).toEqual(["orion-nextjs"]);
  });

  it("maps an EXISTING Next+shadcn repo into ContextFacts (via the graph)", async () => {
    const root = join(tempRoot, "existing");
    mkdirSync(join(root, "src", "app"), { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "app",
        dependencies: { next: "16.5.3" },
        devDependencies: { tailwindcss: "^4.0.0" },
      }),
    );
    writeFileSync(join(root, "pnpm-lock.yaml"), "");
    writeFileSync(join(root, "components.json"), JSON.stringify({ style: "nova" }));
    writeFileSync(
      join(root, "src", "app", "page.tsx"),
      "export default function Home() { return null; }\n",
    );
    const facts = await nextjsFactExtractor.extract(root);
    expect(facts["workspace.state"]).toBe("existing_app");
    expect(facts["workspace.initialized"]).toBe(true);
    expect(facts["project.framework"]).toBe("next");
    expect(facts["project.pm"]).toBe("pnpm");
    expect(facts["ui.hasShadcn"]).toBe(true);
    expect(facts["project.alias"]).toBe("@");
  });

  it("maps an EMPTY folder into empty-state facts", async () => {
    const root = join(tempRoot, "empty");
    mkdirSync(root, { recursive: true });
    const facts = await nextjsFactExtractor.extract(root);
    expect(facts["workspace.state"]).toBe("empty");
    expect(facts["workspace.initialized"]).toBe(false);
    expect(facts["ui.hasShadcn"]).toBe(false);
  });

  it("the registry extracts facts from ALL registered packs", async () => {
    const root = join(tempRoot, "existing");
    const registry = new ExtensionPackRegistry();
    registry.register(nextjsPack);
    registry.register({
      id: "extra",
      version: "1.0.0",
      factExtractors: [{ id: "extra.facts", extract: async () => ({ "extra.flag": true }) }],
    });
    const facts = await registry.extractFacts(root);
    expect(facts["workspace.initialized"]).toBe(true);
    expect(facts["extra.flag"]).toBe(true);
  });
});
