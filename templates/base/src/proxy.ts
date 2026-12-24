import { NextResponse, type NextRequest } from "next/server";

/**
 * Next.js 16 `proxy` (formerly middleware) — routing/headers-only stub.
 *
 * Deliberately dependency-free: it stamps `x-request-id` for tracing and
 * does NOTHING else — no auth, no DB, no session reads. The proxy is NOT an
 * authorization boundary: any real authorization belongs in route handlers
 * and server actions, so header-forge probes can never bypass protection.
 */
export default function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("x-request-id", crypto.randomUUID());
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
