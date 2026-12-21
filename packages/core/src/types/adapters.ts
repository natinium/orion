import { OrionError } from "../errors";
import type { Result } from "../errors";
import type { OrionSessionDto } from "./context";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { z } from "zod";

/**
 * Any Standard Schema compatible validator accepted by Orion contracts.
 * Capability schemas, plugin schemas, and registry entries may all provide
 * Standard Schema implementations instead of Zod specifics.
 */
export type OrionValidator = StandardSchemaV1;

/** Web framework ids Orion generates for. */
export type WebFrameworkId = "next" | "tanstack-start";

/** Database dialects Orion can bind to. */
export type DbDialectId = "libsql" | "postgres" | "pglite" | "d1";

/** Deploy targets Orion can prepare artifacts for. */
export type DeployTargetId = "vercel" | "docker" | "cloudflare-opennext" | "cloudflare-vinext";

/** Billing providers Orion can adapt to. */
export type BillingProviderId = "autumn" | "chapa" | "dodo" | "paystack" | "polar" | "stripe";

/** External service ids Orion can lazily connect to. */
export type ServiceConnectorId =
  | "cloudflare"
  | "github"
  | "neon"
  | "planetscale"
  | "supabase"
  | "vercel";

/** Web framework adapter extension point. */
export interface WebAdapter {
  readonly id: WebFrameworkId;
  readonly serverEntryPoint: string;
}

/** Database dialect adapter extension point. */
export interface DbAdapter {
  readonly id: DbDialectId;
  readonly pushCommand: readonly string[];
}

/** Deploy target adapter extension point. */
export interface DeployAdapter {
  readonly buildCommand: readonly string[];
  readonly id: DeployTargetId;
  readonly outputDirectory: string;
}

/**
 * Auth session contract every Orion auth surface implements.
 *
 * Infrastructure failures are propagated as `Result` errors — never converted
 * to `null` — so a database outage can never masquerade as "signed out".
 */
export interface AuthSessionContract {
  getSession(headers: Headers): Promise<Result<OrionSessionDto | null>>;
  requireRole(headers: Headers, roles: readonly string[]): Promise<OrionSessionDto>;
  requireSession(headers: Headers): Promise<OrionSessionDto>;
}

/** Billing adapter extension point. */
export interface BillingAdapter {
  isConfigured(): boolean;
  readonly provider: BillingProviderId;
}

/** External service connector metadata used by CLI deep links. */
export interface ServiceConnector {
  readonly id: ServiceConnectorId;
  readonly mcpEndpoint?: string;
  readonly repoHome?: string;
  readonly supportsBranching: boolean;
}

/** A question a decision adapter can answer (discriminated on `type`). */
export type DecisionQuestion =
  | {
      readonly default?: boolean;
      readonly id: string;
      readonly prompt: string;
      readonly type: "boolean";
    }
  | {
      readonly default?: string;
      readonly id: string;
      readonly options: readonly string[];
      readonly prompt: string;
      readonly type: "choice";
    }
  | {
      readonly default?: number;
      readonly id: string;
      readonly max: number;
      readonly min: number;
      readonly prompt: string;
      readonly type: "score";
    }
  | {
      readonly default?: string;
      readonly id: string;
      readonly prompt: string;
      readonly rows?: number;
      readonly type: "box";
    };

/** Capability tier of the decision adapter backing a flow. */
export type DecisionModelTier = "language-model-adapter" | "mock-or-heuristic" | "native";

/** Decision adapter extension point (question answering). */
export interface DecisionAdapter {
  ask(questions: readonly DecisionQuestion[]): Promise<Readonly<Record<string, unknown>>>;
  readonly id: string;
  readonly tier: DecisionModelTier;
}

/**
 * Runtime guard: free-form `box` questions require real structured output.
 * A language-model adapter must never receive one — Orion fails fast with a
 * typed {@link OrionError} instead of emitting malformed decisions.
 */
export function assertAdapterQuestionSupported(
  tier: DecisionModelTier,
  questions: readonly DecisionQuestion[],
): void {
  if (tier !== "language-model-adapter") {
    return;
  }
  const unsupported = questions.filter((question) => question.type === "box");
  if (unsupported.length > 0) {
    const ids = unsupported.map((question) => question.id);
    throw new OrionError(
      `Decision tier "language-model-adapter" does not support box questions (${ids.join(", ")}).`,
      {
        code: "DECISION_UNSUPPORTED_BOX",
        details: { tier, unsupportedQuestionIds: ids },
      },
    );
  }
}

/** A typed capability published to the Orion registry. */
export interface CapabilitySpec<TSchema extends z.ZodType = z.ZodType> {
  readonly description?: string;
  readonly id: string;
  readonly schema: TSchema;
  readonly title: string;
}
