import { generatedFeatureRouters } from "../../../.orion/generated/rpc-routers";

/**
 * The oRPC router for the reference template. Procedure implementations live
 * next to their feature (see `src/features/<feature>/api.ts`); registration
 * is DETERMINISTIC through the generated registry (`.orion/generated/rpc-routers.ts`,
 * rebuilt by `orion sync`), so `orion g feature` never rewrites this file.
 * This object is the single wire contract consumed by the RPC handler, the
 * OpenAPI generator, and the typed client.
 */
export const router = {
  ...generatedFeatureRouters,
};

export type OrionRouter = typeof router;
