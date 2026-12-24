import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { UnifiedOption } from "../types";

/**
 * Duplicate-key guard of the unified registry: two adapters must never
 * collide on a Google key (a namespace bug must fail loudly at build time).
 *
 * The shadcn adapter is replaced with one that emits a key owned by the
 * tailwind adapter (`tailwind__radius_token`) — the registry assembler must
 * reject the second occurrence with `GOOGLE_CONTRACT_VIOLATION`.
 */

vi.mock("../adapters/shadcn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../adapters/shadcn")>();
  const colliding: UnifiedOption = {
    key: "tailwind__mode",
    library: "shadcn",
    libraryVersion: "4.24.1",
    category: "theme_layout",
    kind: "choice",
    instructions: "Decide the base corner radius token for the composed UI.",
    criteria: {
      small: "0.375rem base radius",
      medium: "0.625rem base radius",
      large: "1rem base radius",
    },
    defaultValue: "medium",
    compilerSupported: true,
  };
  return {
    ...actual,
    createShadcnAdapter: () => ({
      id: "shadcn",
      extract: async () => [colliding],
    }),
  };
});

/** The adapters package root (this suite runs inside `packages/adapters`). */
const adaptersRoot = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

describe("registry duplicate-key guard", () => {
  it("rejects a cross-adapter key collision with GOOGLE_CONTRACT_VIOLATION", async () => {
    const { buildUnifiedOptionRegistry } = await import("../registry");
    const { OrionError } = await import("@orionstack/core");
    const error = await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot }).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(OrionError);
    const orionError = error as InstanceType<typeof OrionError>;
    expect(orionError.code).toBe("GOOGLE_CONTRACT_VIOLATION");
    expect(orionError.message).toContain("tailwind__mode");
  });

  it("reports the colliding libraries in the error details", async () => {
    const { buildUnifiedOptionRegistry } = await import("../registry");
    try {
      await buildUnifiedOptionRegistry({ projectRoot: adaptersRoot });
      expect.unreachable("duplicate key must throw");
    } catch (cause) {
      const details = (cause as { details?: Record<string, unknown> }).details ?? {};
      expect(details["first"]).toBe("shadcn");
      expect(details["second"]).toBe("tailwind");
    }
  });
});
