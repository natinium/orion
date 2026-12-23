import { RPCHandler } from "@orpc/server/fetch";
import type { OrionRpcContext } from "@/features/todos/api";
import { router } from "@/lib/rpc/router";

/**
 * oRPC endpoint. The RPC protocol lives at `/api/rpc`; procedure
 * implementations and the Orion error map live next to their feature.
 * Authorization is enforced INSIDE procedures (session middleware), so
 * header-forge probes that reach this handler directly still get typed 401s.
 */
const handler = new RPCHandler<OrionRpcContext>(router);

async function handle(request: Request): Promise<Response> {
  const { matched, response } = await handler.handle(request, {
    context: { headers: request.headers },
    prefix: "/api/rpc",
  });
  return matched ? response : new Response("Not Found", { status: 404 });
}

export const GET = handle;
export const POST = handle;
