import { OrionError } from "@orionstack/core";

/**
 * Reusable Orion assertion helpers for workspace and generated-app test
 * suites: typed error-code expectations and secret-literal scanning.
 */

/**
 * Asserts the callable throws (or rejects with) an {@link OrionError} whose
 * `code` equals `code`, and returns the error for further assertions.
 *
 * Accepts both sync and async callables — a promise is awaited and a failing
 * promise is treated as the throw path.
 */
export async function expectOrionErrorCode<TCode extends string>(
  callable: () => unknown,
  code: TCode,
): Promise<OrionError & { code: TCode }> {
  let caught: unknown;
  try {
    const outcome: unknown = callable();
    if (
      outcome !== null &&
      typeof outcome === "object" &&
      "then" in outcome &&
      typeof (outcome as { then: unknown }).then === "function"
    ) {
      await (outcome as PromiseLike<unknown>);
    }
  } catch (error) {
    caught = error;
  }
  if (caught === undefined) {
    throw new Error(`expectOrionErrorCode: callable did not throw (expected code "${code}").`);
  }
  if (caught instanceof OrionError) {
    if (caught.code !== code) {
      throw new Error(
        `expectOrionErrorCode: expected code "${code}" but received "${caught.code}" (${caught.message}).`,
      );
    }
    return caught as OrionError & { code: TCode };
  }
  const message =
    caught instanceof Error ? caught.message : (JSON.stringify(caught) ?? String(caught));
  throw new Error(
    `expectOrionErrorCode: callable threw a non-Orion error (expected code "${code}"): ${message}`,
  );
}

/** One detected secret literal. `preview` is a safe truncated prefix. */
export interface SecretLiteralHit {
  /** 1-based line number of the hit. */
  readonly line: number;
  /** Stable machine id for the detected family. */
  readonly kind: string;
  /** Redacted preview (first 8 chars of the match + ellipsis). */
  readonly preview: string;
}

/**
 * High-signal secret literal families Orion treats as hard failures inside
 * `'use server'` code and shipped artifacts. Every pattern REQUIRES the
 * credential-style tail, so documentation phrases like "rotate your ghp_
 * tokens" or test names mentioning a prefix never false-positive.
 */
const SECRET_PATTERNS: readonly { kind: string; pattern: RegExp }[] = [
  // GitHub fine-grained PAT: github_pat_ + 22+ url-safe chars.
  { kind: "github-fine-grained-pat", pattern: /github_pat_[A-Za-z0-9_-]{22,}/g },
  // GitHub classic PAT: ghp_ + 36 alphanumerics.
  { kind: "github-classic-pat", pattern: /ghp_[A-Za-z0-9]{36,}/g },
  // Stripe-style live secret keys.
  { kind: "stripe-live-secret", pattern: /sk_live_[A-Za-z0-9]{16,}/g },
  // Google API keys.
  { kind: "google-api-key", pattern: /AIza[A-Za-z0-9_-]{30,}/g },
  // AWS access key ids (16 uppercase alphanumerics after the AKIA prefix).
  { kind: "aws-access-key-id", pattern: /AKIA[A-Z0-9]{16}/g },
  // PEM private key blocks.
  { kind: "pem-private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
] as const;

/**
 * Scans arbitrary text for accidental hardcoded secret literals.
 *
 * Matching is credential-tail-aware: a hit requires the real token shape,
 * so prose mentioning a prefix ("the ghp_ family") stays clean.
 */
export function scanTextForSecretLiterals(content: string): SecretLiteralHit[] {
  const hits: SecretLiteralHit[] = [];
  const lineStarts: number[] = [0];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === "\n") {
      lineStarts.push(index + 1);
    }
  }
  const lineOf = (position: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if ((lineStarts[mid] as number) <= position) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return low + 1;
  };
  for (const { kind, pattern } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(content); match !== null; match = pattern.exec(content)) {
      hits.push({
        kind,
        line: lineOf(match.index),
        preview: `${match[0].slice(0, 8)}…`,
      });
    }
  }
  return hits;
}
