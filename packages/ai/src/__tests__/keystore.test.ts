import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  defaultCredentialsPath,
  getGoogleKeyStatus,
  removeGoogleApiKey,
  resolveGoogleApiKey,
  setGoogleApiKey,
} from "../keystore";
import type { KeystoreOptions } from "../keystore";

/** BYOK keystore: 3-tier precedence, atomic 0600 file tier, zero key-byte leaks. */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-keystore-"));
  roots.push(dir);
  return dir;
}

function fileKeystore(dir: string, env: Record<string, string | undefined> = {}): KeystoreOptions {
  return {
    env,
    credentialsPath: join(dir, "orion", "credentials.json"),
    keyring: null,
  };
}

describe("resolveGoogleApiKey tier precedence", () => {
  it("tier 1: env beats everything", async () => {
    const dir = scratch();
    await setGoogleApiKey("file-key", fileKeystore(dir));
    const resolution = await resolveGoogleApiKey(fileKeystore(dir, { GEMINI_API_KEY: "env-key" }));
    expect(resolution).toEqual({ key: "env-key", source: "env" });
  });

  it("tier 2: keychain beats the file tier", async () => {
    const dir = scratch();
    await setGoogleApiKey("file-key", fileKeystore(dir));
    const chainKey = await resolveGoogleApiKey({
      ...fileKeystore(dir),
      keyring: {
        getPassword: () => "chain-key",
        setPassword: () => undefined,
        deletePassword: () => true,
      },
    });
    expect(chainKey).toEqual({ key: "chain-key", source: "keychain" });
  });

  it("tier 3: the credentials file is consulted when env + keychain are empty", async () => {
    const dir = scratch();
    await setGoogleApiKey("file-key", fileKeystore(dir));
    const resolution = await resolveGoogleApiKey(fileKeystore(dir));
    expect(resolution).toEqual({ key: "file-key", source: "file" });
  });

  it("blank env strings do not count as configured (falls through)", async () => {
    const dir = scratch();
    const resolution = await resolveGoogleApiKey(
      fileKeystore(dir, { GOOGLE_GENERATIVE_AI_API_KEY: "   ", GEMINI_API_KEY: "" }),
    );
    expect(resolution).toBeNull();
  });

  it("keychain throws are swallowed cleanly (headless VMs)", async () => {
    const dir = scratch();
    const resolution = await resolveGoogleApiKey({
      ...fileKeystore(dir),
      keyring: {
        getPassword: () => {
          throw new Error("no Secret Service daemon");
        },
        setPassword: () => undefined,
        deletePassword: () => false,
      },
    });
    expect(resolution).toBeNull();
  });

  it("corrupt credentials files are tolerated as absent", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "orion"), { recursive: true });
    const path = join(dir, "orion", "credentials.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, "{not json", "utf8");
    const resolution = await resolveGoogleApiKey(fileKeystore(dir));
    expect(resolution).toBeNull();
  });
});

describe("setGoogleApiKey", () => {
  it("writes the file tier atomically with 0600 on POSIX", async () => {
    const dir = scratch();
    const result = await setGoogleApiKey("sk-orion-test", fileKeystore(dir));
    expect(result).toEqual({ provider: "google", source: "file" });
    const path = join(dir, "orion", "credentials.json");
    expect(existsSync(path)).toBe(true);
    if (process.platform !== "win32") {
      const mode = statSync(path).mode & 0o777;
      expect(mode).toBe(0o600);
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    expect(parsed.google).toBe("sk-orion-test");
  });

  it("preserves unrelated provider entries on rewrite", async () => {
    const dir = scratch();
    const options = fileKeystore(dir);
    await setGoogleApiKey("first", options);
    // Simulate another provider stored alongside.
    const { writeFileSync } = await import("node:fs");
    const path = options.credentialsPath as string;
    const current = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    current.anthropic = "other-key";
    writeFileSync(path, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    await setGoogleApiKey("second", options);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    expect(parsed.google).toBe("second");
    expect(parsed.anthropic).toBe("other-key");
  });

  it("falls back to the file tier when the keychain write throws", async () => {
    const dir = scratch();
    const result = await setGoogleApiKey("chain-fail", {
      ...fileKeystore(dir),
      keyring: {
        getPassword: () => null,
        setPassword: () => {
          throw new Error("no Secret Service daemon");
        },
        deletePassword: () => false,
      },
    });
    expect(result).toEqual({ provider: "google", source: "file" });
  });

  it("stores to the keychain tier when available", async () => {
    const dir = scratch();
    let stored: string | undefined;
    const result = await setGoogleApiKey("chain-key", {
      ...fileKeystore(dir),
      keyring: {
        getPassword: () => stored ?? null,
        setPassword: (value: string) => {
          stored = value;
        },
        deletePassword: () => true,
      },
    });
    expect(result).toEqual({ provider: "google", source: "keychain" });
    expect(stored).toBe("chain-key");
    expect(existsSync(join(dir, "orion", "credentials.json"))).toBe(false);
  });

  it("rejects empty keys with CONFIG_INVALID", async () => {
    const dir = scratch();
    await expect(setGoogleApiKey("   ", fileKeystore(dir))).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });
});

describe("removeGoogleApiKey", () => {
  it("removes the file entry and deletes the file when empty", async () => {
    const dir = scratch();
    const options = fileKeystore(dir);
    await setGoogleApiKey("doomed", options);
    const removed = await removeGoogleApiKey(options);
    expect(removed).toBe(true);
    expect(existsSync(options.credentialsPath as string)).toBe(false);
    const second = await removeGoogleApiKey(options);
    expect(second).toBe(false);
  });

  it("removes the keychain entry when present", async () => {
    const dir = scratch();
    let deleted = false;
    const removed = await removeGoogleApiKey({
      ...fileKeystore(dir),
      keyring: {
        getPassword: () => "chain-key",
        setPassword: () => undefined,
        deletePassword: () => {
          deleted = true;
          return true;
        },
      },
    });
    expect(removed).toBe(true);
    expect(deleted).toBe(true);
  });
});

describe("getGoogleKeyStatus (zero key bytes)", () => {
  it("reports configured + source without ever exposing bytes", async () => {
    const dir = scratch();
    const options = fileKeystore(dir);
    await setGoogleApiKey("secret-bytes-do-not-leak", options);
    const status = await getGoogleKeyStatus(options);
    expect(status).toEqual({ configured: true, provider: "google", source: "file" });
    expect(JSON.stringify(status)).not.toContain("secret-bytes-do-not-leak");
  });

  it("reports the unkeyed state as configured=false source=none", async () => {
    const dir = scratch();
    const status = await getGoogleKeyStatus(fileKeystore(dir));
    expect(status).toEqual({ configured: false, provider: "google", source: "none" });
  });

  it("env-sourced status wins and stays byte-free", async () => {
    const dir = scratch();
    const status = await getGoogleKeyStatus(fileKeystore(dir, { GEMINI_API_KEY: "env-secret" }));
    expect(status).toEqual({ configured: true, provider: "google", source: "env" });
    expect(JSON.stringify(status)).not.toContain("env-secret");
  });
});

describe("defaultCredentialsPath", () => {
  it("uses APPDATA when present (Windows convention)", () => {
    const path = defaultCredentialsPath({ APPDATA: "C:\\Users\\x\\AppData\\Roaming" });
    expect(path).toContain("orion");
    expect(path.endsWith("credentials.json")).toBe(true);
    expect(path.startsWith("C:\\Users\\x\\AppData\\Roaming")).toBe(true);
  });

  it("falls back to ~/.config without APPDATA", () => {
    const path = defaultCredentialsPath({});
    expect(path).toContain(join(".config", "orion", "credentials.json"));
  });
});
