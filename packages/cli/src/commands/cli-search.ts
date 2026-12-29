import { EXIT_CODES } from "@orionstack/core";
import {
  buildUnifiedOptionRegistry,
  createOptionSearch,
  narrowShadcnCatalog,
} from "@orionstack/adapters";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion cli search <query>` — offline, ranked search over the unified
 * option registry reflected from the project's installed libraries
 * (MiniSearch). The data surface: raw ranked lines on stdout in human mode,
 * a `--json` envelope in machine mode.
 */

/** CLI options for `orion cli search`. */
export interface CliSearchCommandOptions {
  readonly json?: boolean;
  readonly limit?: number;
}

/** Renders one search hit as a greppable line. */
function renderHit(hit: {
  category: string;
  instructions: string;
  key: string;
  library: string;
  score: number;
}): string {
  return `${hit.score.toFixed(3).padStart(7)}  ${hit.key.padEnd(34)}  ${hit.instructions}`;
}

/** Clamps the limit to a sane range (1..20). */
function clampLimit(limit: number | undefined): number {
  if (limit === undefined || Number.isNaN(limit)) {
    return 5;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), 20);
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
  const limit = clampLimit(options.limit);

  const snapshot = await buildUnifiedOptionRegistry({ projectRoot: command.cwd });
  const { search } = createOptionSearch(snapshot.options);
  const hits = trimmed === "" ? [] : search(trimmed, limit);

  // Task 11C-Fix STEP 3: the upstream shadcn catalog rides the same search
  // surface — `shadcn_cmp__<name>` hits prove the snapshot resolves in THIS
  // context (monorepo dev AND packed installs).
  // The COMBINED hit list stays within the caller's limit: registry hits
  // rank first, catalog candidates fill the remainder.
  const catalogHits =
    trimmed === "" || hits.length >= limit
      ? []
      : narrowShadcnCatalog({ prompt: trimmed, maxComponents: limit - hits.length })
          .slice(0, limit - hits.length)
          .map((candidate) => ({
            key: candidate.key,
            library: "shadcn-catalog",
            instructions: candidate.description,
            category: candidate.category,
            score: 1,
          }));
  const combinedHits = [...hits, ...catalogHits];

  if (isJsonRequested(options)) {
    writeJsonData(io, "cli search", {
      libraries: snapshot.libraries,
      query: trimmed,
      totalOptions: snapshot.options.length,
      hits: combinedHits,
    });
    return EXIT_CODES.OK;
  }

  io.stderr(
    `◆ ${snapshot.options.length} reflected options from ${Object.keys(snapshot.libraries).sort().join(", ") || "(no libraries detected)"}\n`,
  );
  if (combinedHits.length === 0) {
    io.stderr("  (no hits — try a broader query, e.g. `orion cli search radius`)\n");
    return EXIT_CODES.OK;
  }
  for (const hit of combinedHits) {
    io.stderr(`${renderHit(hit)}\n`);
  }
  return EXIT_CODES.OK;
}
