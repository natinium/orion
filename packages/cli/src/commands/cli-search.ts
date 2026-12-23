import { EXIT_CODES } from "@orionstack/core";
import { searchCapabilities } from "@orionstack/registry";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion cli search <query>` — offline, ranked capability search over the
 * Orion registry (MiniSearch). The data surface: raw ranked lines on
 * stdout in human mode, a `--json` envelope in machine mode.
 */

/** CLI options for `orion cli search`. */
export interface CliSearchCommandOptions {
  readonly json?: boolean;
  readonly limit?: number;
}

/** Renders one search hit as a greppable line. */
function renderHit(hit: {
  command: string;
  description: string;
  id: string;
  score: number;
}): string {
  return `${hit.score.toFixed(3).padStart(7)}  ${hit.command.padEnd(34)}  ${hit.description}`;
}

/**
 * Runs `orion cli search <query>`. Empty results still produce a valid
 * `--json` envelope (with an empty array) — never a null payload.
 */
export async function runCliSearch(
  query: string | undefined,
  options: CliSearchCommandOptions,
  command: CommandContext,
): Promise<number> {
  const { io } = command;
  const trimmed = (query ?? "").trim();

  const limit =
    options.limit === undefined || !Number.isInteger(options.limit) || options.limit <= 0
      ? 5
      : options.limit;
  const results = trimmed === "" ? [] : searchCapabilities(trimmed, limit);

  if (isJsonRequested(options)) {
    writeJsonData(io, "cli search", { query: trimmed, results });
    return EXIT_CODES.OK;
  }

  if (trimmed === "") {
    io.stderr('Enter a query, e.g. `orion cli search "crud table" --json`\n');
    return EXIT_CODES.OK;
  }
  for (const hit of results) {
    io.stdout(`${renderHit(hit)}\n`);
  }
  if (results.length === 0) {
    io.stderr('No matching capabilities. Try: orion cli search "table" --json\n');
  }
  return EXIT_CODES.OK;
}
