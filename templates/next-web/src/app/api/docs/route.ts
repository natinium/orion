import { ApiReference } from "@scalar/nextjs-api-reference";

/**
 * Scalar API reference UI backed by the generated `/api/openapi.json`.
 */
export const GET = ApiReference({
  url: "/api/openapi.json",
});
