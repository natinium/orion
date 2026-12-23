import { Box, Text } from "ink";
import { SLASH_COMMANDS } from "../kernel";

/**
 * `/` slash-command palette: a filtered, keyboard-navigable selector that
 * docks above the input while the user types a leading `/`.
 */

/** Filters the command list by prefix (empty query = full list). */
export function filterSlashCommands(
  query: string,
): readonly { readonly command: string; readonly hint: string }[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed === "") {
    return SLASH_COMMANDS;
  }
  return SLASH_COMMANDS.filter((entry) => entry.command.startsWith(trimmed));
}

/** Palette props (pure render — keyboard state lives in the caller). */
export interface SlashPaletteProps {
  /** Current input text (only the `/…` prefix part matters). */
  readonly query: string;
  /** Index of the highlighted entry. */
  readonly activeIndex: number;
}

/** Renders the filtered command palette. */
export function SlashPalette({ query, activeIndex }: SlashPaletteProps): React.ReactElement {
  const items = filterSlashCommands(query);
  if (items.length === 0) {
    return (
      <Box paddingLeft={2}>
        <Text dimColor>no matching command — /help lists everything</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" paddingLeft={2}>
      {items.map((entry, index) => (
        <Text key={entry.command} color={index === activeIndex ? "cyan" : undefined}>
          {index === activeIndex ? "❯ " : "  "}
          {entry.command}
          <Text dimColor> {entry.hint}</Text>
        </Text>
      ))}
    </Box>
  );
}

/** Clamps an active palette index into the filtered range. */
export function clampPaletteIndex(index: number, query: string): number {
  const items = filterSlashCommands(query);
  if (items.length === 0) {
    return 0;
  }
  return Math.min(Math.max(index, 0), items.length - 1);
}
