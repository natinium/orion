import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Orion proxy: network edge for the landing application.
 *
 * Handles routing-level concerns only (headers, redirects, rewrites).
 * Authentication and authorization never belong here — they live behind the
 * data access layer. This file stays routing-only by Orion contract.
 */
export default function proxy(_request: NextRequest): NextResponse {
  return NextResponse.next();
}
