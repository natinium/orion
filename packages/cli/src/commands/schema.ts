import { EXIT_CODES, OrionError } from "@orionstack/core";
import { getCapabilitySchema } from "@orionstack/registry";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion schema <id>` — dumps the exact JSON Schema (draft 2020-12) input
 * contract for one capability. This is the authoritative argument contract
 * agents must consult before invoking anything.
 */

/** CLI options for `orion schema`. */
export interface SchemaCommandOptions {
  readonly json?: boolean;
}

/**
 * Runs `orion schema <id>`. Unknown ids exit 2 with the list of available
 * capability ids in `error.details.available`.
 */
export async function runSchema(
  id: string | undefined,
  options: SchemaCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;

  if (id === undefined || id.trim() === "") {
    throw new OrionError("schema requires a capability id.", {
      code: "MISSING_REQUIRED_FLAGS",
      details: { suggestedCommand: "orion schema feature.crud --json" },
      exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
      fixCommand: "orion cli search --json",
    });
  }

  try {
    const info = getCapabilitySchema(id.trim());
    if (isJsonRequested(options)) {
      writeJsonData(io, "schema", { ...info });
    } else {
      io.stdout(`${JSON.stringify(info.jsonSchema, null, 2)}\n`);
      io.stderr(`# ${info.id} — ${info.description}\n`);
    }
    return EXIT_CODES.OK;
  } catch (cause) {
    if (cause instanceof OrionError) {
      throw cause;
    }
    throw new OrionError(`Failed to project schema for "${id}".`, {
      cause,
      code: "MANIFEST_CORRUPT",
      details: { id },
    });
  }
}
