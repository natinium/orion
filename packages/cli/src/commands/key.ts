import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  createOrionGoogleRegistry,
  getGoogleKeyStatus,
  guardedDecide,
  missingApiKeyError,
  removeGoogleApiKey,
  resolveGoogleApiKey,
  setGoogleApiKey,
} from "@orionstack/ai";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion key` — the zero-friction BYOK KeyStore command surface (Task 10B
 * STEP 1).
 *
 * `orion key set google` stores the decision-model key ONCE per machine
 * (OS-native keychain when available, atomically-written 0o600 credentials
 * file otherwise). External coding harnesses never see the raw secret: every
 * subsequent `orion build` / `orion decide` resolves the key through
 * `resolveGoogleApiKey()` (env → keychain → file). Raw key bytes are never
 * echoed, logged, or emitted — masked TTY input or piped stdin only.
 */

/** Supported key providers (v3 ships Google; legacy natives resolve via env). */
const KEY_PROVIDERS = ["google"] as const;

/** Subcommands of `orion key`. */
export type KeyCommandAction = "remove" | "set" | "status" | "test";

/** CLI options for every `orion key` subcommand. */
export interface KeyCommandOptions {
  readonly json?: boolean;
  /**
   * Raw key passed as a positional CLI argument (shorthand `orion key "<KEY>"`
   * or `orion key set [provider] "<KEY>"`). When present it replaces the
   * masked-TTY/piped-stdin reader; the command prints a shell-history
   * security note because raw argv can land in shell history files.
   */
  readonly apiKeyArg?: string;
}

/** Injectable dependencies for deterministic tests. */
export interface KeyCommandDeps {
  /** Reads the raw key (tests inject; production reads TTY/stdin). */
  readonly readKey?: () => Promise<string>;
  /** Env map override (defaults to the process env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Credentials-file override (tests inject a temp path). */
  readonly credentialsPath?: string;
  /** Registry factory override (tests inject a mock decision model). */
  readonly createRegistry?: typeof createOrionGoogleRegistry;
  /** Clock override for the latency reading (tests). */
  readonly now?: () => number;
}

/** Reads a key from a TTY via a masked clack `password` prompt. */
async function readKeyFromTty(): Promise<string> {
  const clack = await import("@clack/prompts");
  const answer = await clack.password({
    message: "Paste the Google AI Studio API key (input hidden):",
    output: process.stderr,
  });
  if (clack.isCancel(answer)) {
    throw new OrionError("Key input canceled.", {
      code: "ABORTED",
      exitCode: EXIT_CODES.ABORTED_CONFIRMATION,
    });
  }
  return String(answer);
}

/** Reads a key from piped stdin (non-interactive; never echoed). */
function readKeyFromStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let piped = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      piped += chunk;
    });
    process.stdin.on("end", () => resolve(piped));
    process.stdin.on("error", reject);
  });
}

/** Builds the production key reader: piped stdin first, masked TTY prompt second. */
function defaultKeyReader(_io: CommandContext["io"]): () => Promise<string> {
  return async () => {
    // Piped stdin always wins (CI / scripts / `echo <key> | orion key set google`).
    // A piped stream reports `isTTY === undefined` — only a real terminal
    // reports `true`, so the masked prompt is reserved for exactly that.
    if (process.stdin.isTTY !== true) {
      return readKeyFromStdin();
    }
    return readKeyFromTty();
  };
}

/** Validates the provider argument; `google` is the v3 provider. */
function requireProvider(provider: string | undefined): "google" {
  const normalized = (provider ?? "google").toLowerCase();
  if (!(KEY_PROVIDERS as readonly string[]).includes(normalized)) {
    throw new OrionError(
      `Unknown key provider "${normalized}". v3 supports: ${KEY_PROVIDERS.join(", ")}.`,
      {
        code: "MISSING_REQUIRED_FLAGS",
        details: { available: KEY_PROVIDERS },
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand: "orion key set google",
      },
    );
  }
  return "google";
}

/**
 * Runs one `orion key <set|status|remove|test>` subcommand. Exit codes:
 * 0 success · 2 validation/missing key · 3 canceled input.
 */
export async function runKey(
  action: KeyCommandAction,
  providerArg: string | undefined,
  options: KeyCommandOptions,
  command: CommandContext,
  deps: KeyCommandDeps = {},
): Promise<number> {
  const { io } = command;
  const jsonRequested = isJsonRequested(options);
  const provider = requireProvider(providerArg);
  const keystoreOptions = {
    ...(deps.env === undefined ? {} : { env: deps.env }),
    ...(deps.credentialsPath === undefined ? {} : { credentialsPath: deps.credentialsPath }),
  };

  if (action === "set") {
    const viaArgument = options.apiKeyArg !== undefined && options.apiKeyArg.trim() !== "";
    const raw = viaArgument ? options.apiKeyArg : await (deps.readKey ?? defaultKeyReader(io))();
    const key = raw.trim();
    if (key === "") {
      throw new OrionError("No API key received — input was empty.", {
        code: "MISSING_REQUIRED_FLAGS",
        exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
        fixCommand:
          'orion key "<KEY>"   # or: orion key set google   # or pipe it: echo <key> | orion key set google',
      });
    }
    const result = await setGoogleApiKey(key, keystoreOptions);
    if (jsonRequested) {
      writeJsonData(io, "key.set", { ok: true, viaArgument, ...result });
    } else {
      io.stderr(
        `✔ Google decision-model key stored (${result.source}).\n` +
          (viaArgument
            ? "  ▲ The key rode in as a CLI argument — it may sit in your shell history; rotate it if that history is shared.\n"
            : "") +
          "  Verify: `orion key status` · live check: `orion key test`\n",
      );
    }
    return EXIT_CODES.OK;
  }

  if (action === "status") {
    const status = await getGoogleKeyStatus(keystoreOptions);
    if (jsonRequested) {
      writeJsonData(io, "key.status", { ok: true, ...status });
    } else {
      io.stderr(
        status.configured
          ? `✔ Google decision-model key configured (source: ${status.source}).\n`
          : `▲ No Google decision-model key stored — AI commands will fail loudly (exit 2).\n  (fix: orion key set google)\n`,
      );
    }
    return EXIT_CODES.OK;
  }

  if (action === "remove") {
    const removed = await removeGoogleApiKey(keystoreOptions);
    if (jsonRequested) {
      writeJsonData(io, "key.remove", { ok: true, removed, provider });
    } else {
      io.stderr(
        removed
          ? `✔ Google key removed from the keystore.\n`
          : `▲ No stored Google key found (env-provided keys are untouched).\n`,
      );
    }
    return EXIT_CODES.OK;
  }

  // action === "test": a minimal REAL 1-question `noul` ping against
  // gemini-decision-2. Fails loudly (exit 2) when unkeyed — zero offline
  // guessing, zero mock models on this surface.
  const resolution = await resolveGoogleApiKey(keystoreOptions);
  if (resolution === null) {
    throw missingApiKeyError();
  }
  const registryFactory = deps.createRegistry ?? createOrionGoogleRegistry;
  const registry = registryFactory({ apiKey: resolution.key });
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();
  const { result, telemetry } = await guardedDecide({
    model: registry.decisionModel,
    modelId: registry.decisionModelId,
    state: "Arithmetic sanity ping for the Orion decision engine.",
    questions: {
      is_arithmetic_sane: {
        type: "boolean",
        instructions: "Answer the trivial arithmetic judgment about the shared state.",
        criteria: {
          true: "2 + 2 equals 4",
          false: "2 + 2 does not equal 4",
        },
      },
    },
  });
  const answer = result.answers["is_arithmetic_sane"] as
    | { readonly probability?: number; readonly type?: string }
    | undefined;
  const probability = typeof answer?.probability === "number" ? answer.probability : undefined;
  const latencyMs = now() - startedAt;
  const passed = probability !== undefined && probability >= 0.9;
  const report = {
    endpoint: "v1beta/decisions",
    latencyMs,
    model: registry.decisionModelId,
    ok: passed,
    probability,
    questionCount: telemetry.questionCount,
    source: resolution.source,
    usage: { inputTokens: telemetry.inputTokens, totalOutputTokens: telemetry.outputTokens ?? 0 },
  };
  if (jsonRequested) {
    writeJsonData(io, "key.test", report);
  } else {
    io.stderr(
      `${passed ? "✔" : "✗"} gemini-decision-2 ping ${passed ? "passed" : "FAILED"}: ` +
        `probability=${probability ?? "n/a"} latency=${latencyMs}ms ` +
        `outputTokens=${telemetry.outputTokens ?? 0} (noul contract bills 0) keySource=${resolution.source}\n`,
    );
  }
  return passed ? EXIT_CODES.OK : EXIT_CODES.RUNTIME_ERROR;
}
