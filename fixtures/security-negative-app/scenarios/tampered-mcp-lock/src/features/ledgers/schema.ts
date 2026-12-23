import { z } from "zod";

export const listLedgersInputSchema = z.object({ paid: z.boolean().optional() });
