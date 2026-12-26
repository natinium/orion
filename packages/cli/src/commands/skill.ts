import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODES, OrionError } from "@orionstack/core";
import { isJsonRequested } from "../command-context";
import type { CommandContext } from "../command-context";
import { writeJsonData } from "../io";

/**
 * `orion skill install [--json]` (Task 10E STEP 6) — copies the bundled
 * `skills/orion/SKILL.md` agent fast-path guide into the HOME skill dirs
 * every major coding agent auto-reads (`~/.agents/skills/orion/` for
 * Antigravity/OpenCode/Codex/Cursor, `~/.claude/skills/orion/` for Claude
 * Code). After this, even an agent opened in a brand-new EMPTY directory
 * knows the exact 4-step Orion workflow on turn 1.
 */

/** HOME-relative destinations (the agent skill-convention paths). */
const SKILL_TARGETS: readonly string[] = [
  ".agents/skills/orion/SKILL.md",
  ".claude/skills/orion/SKILL.md",
];

/** The bundled source file, resolved from the CLI package root. */
export function resolveBundledSkillPath(fromDir = dirname(fileURLToPath(import.meta.url))): string {
  let current = fromDir;
  for (;;) {
    const candidate = join(current, "skills", "orion", "SKILL.md");
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new OrionError(
        "The bundled skills/orion/SKILL.md could not be located next to the CLI install.",
        { code: "INTERNAL_ERROR", fixCommand: "Reinstall @orionstack/cli" },
      );
    }
    current = parent;
  }
}

/** Copies the bundled SKILL.md into every HOME skill target (idempotent). */
export function installSkillFiles(
  homeDir: string,
  sourcePath: string,
): readonly { readonly path: string; readonly action: "installed" }[] {
  const installed: { path: string; action: "installed" }[] = [];
  for (const target of SKILL_TARGETS) {
    const absolute = join(homeDir, target);
    mkdirSync(dirname(absolute), { recursive: true });
    copyFileSync(sourcePath, absolute);
    installed.push({ path: absolute, action: "installed" });
  }
  return installed;
}

export interface SkillCommandOptions {
  readonly json?: boolean;
}

export interface SkillCommandDeps {
  /** HOME override (tests inject a temp dir). */
  readonly homeDir?: string;
  /** Source override (tests inject a fixture file). */
  readonly sourcePath?: string;
}

/** Runs `orion skill install`. Exit code 0 on success. */
export async function runSkillInstall(
  options: SkillCommandOptions,
  command: CommandContext,
  deps: SkillCommandDeps = {},
): Promise<number> {
  const { io } = command;
  const sourcePath = deps.sourcePath ?? resolveBundledSkillPath();
  const homeDir = deps.homeDir ?? homedir();
  const installed = installSkillFiles(homeDir, sourcePath);

  if (isJsonRequested(options)) {
    writeJsonData(io, "skill install", {
      ok: true,
      source: sourcePath,
      installed,
    });
  } else {
    io.stderr(`◆ Orion skill guide installed for coding agents:\n`);
    for (const entry of installed) {
      io.stderr(`  ✔ ${entry.path}\n`);
    }
    io.stderr(`  (source: ${sourcePath})\n`);
  }
  return EXIT_CODES.OK;
}
