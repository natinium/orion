"use client";

import { RPCLink } from "@orpc/client/fetch";
import { createORPCClient } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import type { OrionRouter } from "./router";

/**
 * Browser-side typed oRPC client. Talks to its own origin's `/api/rpc`, so
 * cookies (session auth) are attached automatically by the browser.
 *
 * `fetch` is resolved lazily at CALL time (RPCLink otherwise binds the
 * global at construction, which would freeze out patched fetches — Next.js
 * instrumentation and MSW 3 interception in tests).
 */
const rpcLink = new RPCLink({
  url: () => `${window.location.origin}/api/rpc`,
  fetch: (request, init) => fetch(request, init),
});

export const client: RouterClient<OrionRouter> = createORPCClient(rpcLink);
