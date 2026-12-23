import { OpenAPIGenerator } from "@orpc/openapi";
import { router } from "@/lib/rpc/router";

/**
 * Generated OpenAPI 3.1 document for the Orion RPC contract, rendered by
 * Scalar at `/api/docs` and snapshotted into `.orion/generated/openapi.json`.
 */
export async function GET(): Promise<Response> {
  const generator = new OpenAPIGenerator({});
  const spec = await generator.generate(router, {
    info: {
      description: "Orion reference todos API — typed oRPC procedures with session auth.",
      title: "Orion Todos API",
      version: "1.0.0",
    },
    servers: [{ description: "Same origin", url: "/api/rpc" }],
  });
  return Response.json(spec, {
    headers: { "cache-control": "public, max-age=60" },
  });
}
