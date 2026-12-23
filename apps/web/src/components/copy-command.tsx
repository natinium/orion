"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Copyable terminal command for the launch showcase (Task 08 D4.1).
 *
 * Client component because the clipboard is a browser API; the page itself
 * stays a server component. Falls back to a hidden-textarea copy when
 * `navigator.clipboard` is unavailable (non-secure contexts).
 */
export function CopyCommand({
  comment,
  command,
}: {
  readonly comment: string;
  readonly command: string;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current !== null) {
        clearTimeout(resetTimer.current);
      }
    };
  }, []);

  const copy = useCallback(async () => {
    try {
      if (navigator.clipboard !== undefined) {
        await navigator.clipboard.writeText(command);
      } else {
        const helper = document.createElement("textarea");
        helper.value = command;
        document.body.appendChild(helper);
        helper.select();
        document.execCommand("copy");
        helper.remove();
      }
      setCopied(true);
      if (resetTimer.current !== null) {
        clearTimeout(resetTimer.current);
      }
      resetTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }, [command]);

  return (
    <button
      className="group flex w-full cursor-pointer items-center justify-between gap-4 rounded-lg border border-neutral-800 bg-neutral-900/60 px-4 py-3 text-left transition-colors hover:border-neutral-600"
      onClick={copy}
      type="button"
    >
      <span className="min-w-0">
        <span className="block text-[11px] uppercase tracking-wider text-neutral-500">
          {comment}
        </span>
        <span className="block truncate font-mono text-sm text-neutral-200">
          <span className="text-neutral-600">$ </span>
          {command}
        </span>
      </span>
      <span
        aria-live="polite"
        className={`shrink-0 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
          copied
            ? "border-neutral-500 text-neutral-200"
            : "border-neutral-800 text-neutral-500 group-hover:text-neutral-300"
        }`}
      >
        {copied ? "copied" : "copy"}
      </span>
    </button>
  );
}
