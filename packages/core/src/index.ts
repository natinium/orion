import { z } from "zod";
import type { StandardSchemaV1 } from "@standard-schema/spec";

/** Orion contracts, schemas, and shared types. */
export const ORION_PACKAGE_NAME = "@orionstack/core";

export const ORION_VERSION = "0.1.0";

/** Any Standard Schema compatible validator accepted by Orion contracts. */
export type OrionValidator = StandardSchemaV1;

/** Version of the `orion.json` manifest contract emitted by Orion tooling. */
export const ORION_MANIFEST_VERSION_SCHEMA = z.literal(1) satisfies OrionValidator;
