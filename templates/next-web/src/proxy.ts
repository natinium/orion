import { NextResponse, type NextRequest } from "next/server";

/**
 * Next.js 16 `proxy` (formerly middleware).
 *
 * Deliberately dependency-free: it stamps `x-orion-request-id` for tracing
 * and does NOTHING else — no auth, no DB, no session reads. Authorization
 * stays authoritative in route handlers and DAL guards, so header-forge
 * probes (e.g. `x-middleware-subrequest`) can never bypass protection.
 */
export default function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("x-orion-request-id", crypto.randomUUID());
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
