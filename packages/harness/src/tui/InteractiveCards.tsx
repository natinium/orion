import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { KernelApproval, KernelQuestion } from "../kernel";

/**
 * Interactive blocking cards: a choice/text `QuestionCard` and a Y/N
 * `ApprovalCard`. Each owns its keyboard scope via `useInput({ isActive })`
 * so the docked prompt stays inert while a card is open.
 */

/** Choice/text question card. */
export function QuestionCard({
  question,
  onAnswer,
}: {
  readonly question: KernelQuestion;
  readonly onAnswer: (value: string) => void;
}): React.ReactElement {
  const choices = question.choices ?? [];
  const [activeIndex, setActiveIndex] = useState(0);
  const [textValue, setTextValue] = useState("");

  useInput(
    (input, key) => {
      if (choices.length > 0) {
        if (key.upArrow) {
          setActiveIndex((index) => Math.max(index - 1, 0));
          return;
        }
        if (key.downArrow) {
          setActiveIndex((index) => Math.min(index + 1, choices.length - 1));
          return;
        }
        if (key.return) {
          onAnswer(choices[activeIndex] ?? choices[0] ?? "");
          return;
        }
        // Numeric quick-pick: 1..9.
        const numeric = Number.parseInt(input, 10);
        if (!Number.isNaN(numeric) && numeric >= 1 && numeric <= choices.length) {
          onAnswer(choices[numeric - 1]!);
        }
        return;
      }
      if (key.return) {
        const value = textValue.trim();
        onAnswer(value === "" ? (question.defaultValue ?? "") : value);
        return;
      }
      if (key.backspace || key.delete) {
        setTextValue((value) => value.slice(0, -1));
        return;
      }
      if (input.length > 0 && !key.ctrl && !key.meta) {
        setTextValue((value) => value + input);
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        ? {question.question}
      </Text>
      {choices.length > 0 ? (
        choices.map((choice, index) => (
          <Text key={choice} color={index === activeIndex ? "cyan" : undefined}>
            {index === activeIndex ? "❯ " : "  "}
            {index + 1}. {choice}
          </Text>
        ))
      ) : (
        <Text>
          ❯ {textValue}
          <Text dimColor>
            {textValue === "" && question.defaultValue !== undefined
              ? `(default: ${question.defaultValue})`
              : ""}
          </Text>
        </Text>
      )}
    </Box>
  );
}

/** Y/N approval card for destructive or disk-writing actions. */
export function ApprovalCard({
  approval,
  onAnswer,
}: {
  readonly approval: KernelApproval;
  readonly onAnswer: (yes: boolean) => void;
}): React.ReactElement {
  useInput(
    (input, key) => {
      if (key.return) {
        onAnswer(true);
        return;
      }
      if (key.escape) {
        onAnswer(false);
        return;
      }
      const lower = input.toLowerCase();
      if (lower === "y" || lower === "n") {
        onAnswer(lower === "y");
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text bold color="yellow">
        ⚠ {approval.action}
      </Text>
      <Text dimColor>{approval.reason}</Text>
      <Text>
        Allow? <Text bold>[Y]</Text> yes · <Text bold>[N]</Text> no · Esc cancels
      </Text>
    </Box>
  );
}
