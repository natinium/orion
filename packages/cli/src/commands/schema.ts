import { EXIT_CODES, OrionError } from "@orionstack/core";
import {
  buildUnifiedOptionRegistry,
  serializeForAiSdkDecide,
  serializeForGoogleDecisions,
} from "@orionstack/adapters";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion schema <key>` — dumps the exact Google Decisions API + AI SDK
 * `experimental_decide` question schema for one reflected option key, so
 * agents can see precisely what a decision call would carry.
 */

/** CLI options for `orion schema`. */
export interface SchemaCommandOptions {
  readonly json?: boolean;
}

/** Runs `orion schema <key>`. */
export async function runSchema(
  key: string,
  options: SchemaCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const snapshot = await buildUnifiedOptionRegistry({ projectRoot: command.cwd });
  const option = snapshot.options.find((entry) => entry.key === key);
  if (option === undefined) {
    throw new OrionError(`Unknown option key "${key}".`, {
      code: "CONFIG_INVALID",
      details: {
        availableSamples: snapshot.options.slice(0, 8).map((entry) => entry.key),
        totalOptions: snapshot.options.length,
      },
      fixCommand: 'orion cli search "<query>"  # find valid keys first',
    });
  }

  const data = {
    aiSdk: serializeForAiSdkDecide(option),
    compilerSupported: option.compilerSupported,
    defaultValue: option.defaultValue,
    google: serializeForGoogleDecisions(option),
    key: option.key,
    library: option.library,
    libraryVersion: option.libraryVersion,
  };

  if (isJsonRequested(options)) {
    writeJsonData(io, "schema", data);
  } else {
    io.stderr(`◆ ${option.key} (${option.library}@${option.libraryVersion})\n`);
    io.stderr(`${JSON.stringify(data.google, null, 2)}\n`);
  }
  return EXIT_CODES.OK;
}
