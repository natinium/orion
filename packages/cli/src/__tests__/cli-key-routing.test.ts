import { afterEach, describe, expect, it, vi } from "vitest";
import { makeIo } from "./helpers";
import { runCli } from "../index";

/**
 * Commander routing for the ergonomic `orion key` surface (Task 10C-Fix
 * STEP 3): the root command doubles as the shorthand `orion key "<KEY>"`
 * (stored under the default `google` provider), bare `orion key` is a
 * status readout, and the explicit subcommands keep winning over the
 * shorthand. The keystore module is mocked — routing only, zero keystore
 * side effects on any platform.
 */

const runKeyMock = vi.fn<(typeof import("../commands/key"))["runKey"]>();

vi.mock("../commands/key.js", () => ({
  runKey: (...args: unknown[]) => runKeyMock(...(args as Parameters<typeof runKeyMock>)),
}));

function invoke(argv: string[]): Promise<number> {
  const io = makeIo({}, false);
  return runCli(argv, { binName: "orion", io });
}

afterEach(() => {
  runKeyMock.mockReset();
  runKeyMock.mockResolvedValue(0);
});

describe("orion key routing", () => {
  it('routes `orion key "AQ.test-secret-value"` to set/google with the key literal', async () => {
    runKeyMock.mockResolvedValue(0);
    const code = await invoke(["key", "AQ.test-secret-value"]);
    expect(code).toBe(0);
    expect(runKeyMock).toHaveBeenCalledTimes(1);
    expect(runKeyMock).toHaveBeenCalledWith(
      "set",
      "google",
      { json: false, apiKeyArg: "AQ.test-secret-value" },
      expect.anything(),
    );
  });

  it("routes bare `orion key` to a status readout", async () => {
    runKeyMock.mockResolvedValue(0);
    const code = await invoke(["key"]);
    expect(code).toBe(0);
    expect(runKeyMock).toHaveBeenCalledWith(
      "status",
      undefined,
      { json: false },
      expect.anything(),
    );
  });

  it("keeps `orion key status` on the status subcommand (never treated as a key)", async () => {
    runKeyMock.mockResolvedValue(0);
    await invoke(["key", "status", "--json"]);
    expect(runKeyMock).toHaveBeenCalledWith("status", undefined, { json: true }, expect.anything());
  });

  it("routes `orion key set google AQ.xxx` with provider and key literal", async () => {
    runKeyMock.mockResolvedValue(0);
    await invoke(["key", "set", "google", "AQ.with-provider"]);
    expect(runKeyMock).toHaveBeenCalledWith(
      "set",
      "google",
      { json: false, apiKeyArg: "AQ.with-provider" },
      expect.anything(),
    );
  });

  it("routes `orion key set AQ.xxx` (no provider) to the default google provider", async () => {
    runKeyMock.mockResolvedValue(0);
    await invoke(["key", "set", "AQ.key-shaped-literal-1234567890"]);
    expect(runKeyMock).toHaveBeenCalledWith(
      "set",
      "google",
      { json: false, apiKeyArg: "AQ.key-shaped-literal-1234567890" },
      expect.anything(),
    );
  });

  it("keeps the strict unknown-provider error for provider-shaped tokens", async () => {
    runKeyMock.mockResolvedValue(0);
    await invoke(["key", "set", "openai"]);
    expect(runKeyMock).toHaveBeenCalledWith("set", "openai", { json: false }, expect.anything());
  });

  it("refuses `orion key google` (would store the provider name as a key)", async () => {
    // runCli converts the thrown OrionError into exit code 2 + a JSON failure
    // envelope on stderr (io is non-TTY in tests).
    const io = makeIo({}, false);
    const code = await runCli(["key", "google"], { binName: "orion", io });
    expect(code).toBe(2);
    const parsed = JSON.parse(io.err()) as {
      error: { code: string; fixCommand: string; message: string };
    };
    expect(parsed.error.code).toBe("MISSING_REQUIRED_FLAGS");
    expect(parsed.error.fixCommand).toBe('orion key "<KEY>"');
    expect(parsed.error.message).toContain("would store the literal provider name");
    expect(runKeyMock).not.toHaveBeenCalled();
  });
});
