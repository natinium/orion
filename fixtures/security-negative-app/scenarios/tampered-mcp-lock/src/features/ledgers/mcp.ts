import { z } from "zod";
import { computeToolDescriptorHash, type OrionToolDescriptor } from "@orionstack/next";
import * as dal from "./dal";
import { listLedgersInputSchema } from "./schema";

void computeToolDescriptorHash;
void dal;

const listLedgersInputJson = z.toJSONSchema(listLedgersInputSchema, { io: "input" });

export const ledgerToolDescriptors = [
  {
    description: "List the authenticated user's ledgers, optionally filtered by paid state.",
    inputSchemaJson: listLedgersInputJson,
    name: "list_ledgers",
  },
] as const satisfies readonly OrionToolDescriptor[];
