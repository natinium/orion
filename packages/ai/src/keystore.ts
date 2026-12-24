import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { OrionError } from "@orionstack/core";

/**
 * Zero-friction BYOK KeyStore (Task 10B STEP 1).
 *
 * Users run `orion key set google` ONCE per machine; every external coding
 * harness (Claude Code, Codex, OpenCode, …) then works in any folder without
 * ever seeing the raw secret in its prompt context.
 *
 * 3-tier resolution order for `resolveGoogleApiKey()`:
 * 1. Process env (`GOOGLE_GENERATIVE_AI_API_KEY` | `GEMINI_API_KEY`)
 * 2. OS native keychain (`@napi-rs/keyring`, service `orionstack`, account
 *    `google` — prebuilt N-API binaries, zero node-gyp; any keychain failure
 *    on headless Linux/Docker falls through cleanly)
 * 3. Hardened XDG fallback file (`${APPDATA || ~/.config}/orion/credentials.json`,
 *    written atomically with mode 0o600 on POSIX)
 *
 * The API NEVER returns or logs raw key bytes except through
 * `resolveGoogleApiKey()` (which callers consume to configure the provider);
 * status/telemetry surfaces expose only the `source` tier.
 */

/** OS-native keychain service name for Orion entries. */
export const KEYCHAIN_SERVICE = "orionstack";

/** OS-native keychain account name for the Google decision-model key. */
export const KEYCHAIN_ACCOUNT = "google";

/** Env vars checked (in order) for the Google decision-model key. */
const GOOGLE_KEY_ENV_VARS = ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"] as const;

/** Where a resolved key came from. `none` is only used by status. */
export type GoogleKeySource = "env" | "keychain" | "file" | "none";

/** A resolved key + its tier (consumers configure the provider from this). */
export interface GoogleKeyResolution {
  readonly key: string;
  readonly source: Exclude<GoogleKeySource, "none">;
}

/** Status surface — NEVER carries key bytes. */
export interface GoogleKeyStatus {
  readonly provider: "google";
  readonly configured: boolean;
  readonly source: GoogleKeySource;
}

/** Minimal shape of an `@napi-rs/keyring` credential entry. */
interface KeyringEntryLike {
  getPassword(): string | null;
  setPassword(value: string): void;
  deletePassword(): boolean;
}

/** Injectable dependencies for deterministic tests and headless embedding. */
export interface KeystoreOptions {
  /** Env map (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Credentials-file override (tests inject a temp path). */
  readonly credentialsPath?: string;
  /** Keyring entry override (`null` disables the keychain tier entirely). */
  readonly keyring?: KeyringEntryLike | null;
}

/** Trimmed key string, or undefined when absent/blank. */
function trimKey(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Default credentials-file location: APPDATA (Windows) or ~/.config. */
export function defaultCredentialsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const base = trimKey(env.APPDATA) ?? join(homedir(), ".config");
  return join(base, "orion", "credentials.json");
}

/** Loads the OS-native keyring entry; returns null when unavailable. */
async function loadKeyringEntry(options: KeystoreOptions): Promise<KeyringEntryLike | null> {
  if (options.keyring !== undefined) {
    return options.keyring;
  }
  try {
    const mod = (await import("@napi-rs/keyring")) as unknown as {
      Entry: new (args: { service: string; account: string }) => KeyringEntryLike;
      default?: { Entry: new (args: { service: string; account: string }) => KeyringEntryLike };
    };
    const EntryCtor = mod.Entry ?? mod.default?.Entry;
    if (EntryCtor === undefined) {
      return null;
    }
    return new EntryCtor({ service: KEYCHAIN_SERVICE, account: KEYCHAIN_ACCOUNT });
  } catch {
    // Headless Linux VMs / Docker without a Secret Service daemon — the
    // keychain tier is simply absent and the file tier takes over.
    return null;
  }
}

/** Reads one credential tier's key, or undefined. */
function readCredentialsFile(path: string): Record<string, string> {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const strings: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed ?? {})) {
      if (typeof value === "string") {
        strings[name] = value;
      }
    }
    return strings;
  } catch {
    // A corrupt credentials file must never crash resolution — treat as
    // absent; `set` will rewrite it atomically.
    return {};
  }
}

/**
 * Resolves the Google decision-model API key through the 3-tier order.
 * Returns `null` when no tier holds a key — callers then throw
 * `OrionError(MISSING_API_KEY, exit 2)` (never guess offline).
 */
export async function resolveGoogleApiKey(
  options: KeystoreOptions = {},
): Promise<GoogleKeyResolution | null> {
  const env = options.env ?? process.env;

  // Tier 1 — process env.
  for (const name of GOOGLE_KEY_ENV_VARS) {
    const fromEnv = trimKey(env[name]);
    if (fromEnv !== undefined) {
      return { key: fromEnv, source: "env" };
    }
  }

  // Tier 2 — OS-native keychain.
  const entry = await loadKeyringEntry(options);
  if (entry !== null) {
    try {
      const fromChain = trimKey(entry.getPassword());
      if (fromChain !== undefined) {
        return { key: fromChain, source: "keychain" };
      }
    } catch {
      // Fall through to the file tier.
    }
  }

  // Tier 3 — hardened XDG fallback file.
  const path = options.credentialsPath ?? defaultCredentialsPath(env);
  const fromFile = trimKey(readCredentialsFile(path).google);
  if (fromFile !== undefined) {
    return { key: fromFile, source: "file" };
  }

  return null;
}

/**
 * Atomically writes the credentials file (mode 0o600 on POSIX). Preserves
 * unrelated provider entries already present in the file.
 */
function writeCredentialsFile(path: string, credentials: Record<string, string>): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(credentials, null, 2)}\n`, "utf8");
  if (process.platform !== "win32") {
    chmodSync(tmp, 0o600);
  }
  renameSync(tmp, path);
}

/** Result of a successful `set` — never carries key bytes. */
export interface GoogleKeySetResult {
  readonly provider: "google";
  readonly source: "keychain" | "file";
}

/**
 * Stores the Google decision-model key: OS-native keychain when available,
 * atomically-written 0o600 credentials file otherwise. Throws
 * `CONFIG_INVALID` on empty input.
 */
export async function setGoogleApiKey(
  key: string,
  options: KeystoreOptions = {},
): Promise<GoogleKeySetResult> {
  const trimmed = trimKey(key);
  if (trimmed === undefined) {
    throw new OrionError("The Google API key must be a non-empty string.", {
      code: "CONFIG_INVALID",
      exitCode: 2,
      fixCommand: "orion key set google",
    });
  }

  const entry = await loadKeyringEntry(options);
  if (entry !== null) {
    try {
      entry.setPassword(trimmed);
      return { provider: "google", source: "keychain" };
    } catch {
      // Keychain unavailable — fall through to the file tier.
    }
  }

  const path = options.credentialsPath ?? defaultCredentialsPath(options.env ?? process.env);
  const credentials = readCredentialsFile(path);
  credentials.google = trimmed;
  writeCredentialsFile(path, credentials);
  return { provider: "google", source: "file" };
}

/**
 * Removes the stored Google key from every persistent tier (keychain +
 * credentials file). Env-provided keys are untouched — they are the
 * caller's environment, not the keystore's.
 */
export async function removeGoogleApiKey(options: KeystoreOptions = {}): Promise<boolean> {
  let removed = false;

  const entry = await loadKeyringEntry(options);
  if (entry !== null) {
    try {
      removed = entry.deletePassword() || removed;
    } catch {
      // Absent keychain — nothing to remove there.
    }
  }

  const path = options.credentialsPath ?? defaultCredentialsPath(options.env ?? process.env);
  if (existsSync(path)) {
    const credentials = readCredentialsFile(path);
    if (credentials.google !== undefined) {
      delete credentials.google;
      removed = true;
      if (Object.keys(credentials).length === 0) {
        rmSync(path, { force: true });
      } else {
        writeCredentialsFile(path, credentials);
      }
    }
  }

  return removed;
}

/**
 * Status probe — NEVER returns or logs raw key bytes. `configured: false`
 * with `source: "none"` tells callers to run `orion key set google`.
 */
export async function getGoogleKeyStatus(options: KeystoreOptions = {}): Promise<GoogleKeyStatus> {
  const resolution = await resolveGoogleApiKey(options);
  return {
    provider: "google",
    configured: resolution !== null,
    source: resolution?.source ?? "none",
  };
}
