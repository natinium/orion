import type { NextConfig } from "next";

/**
 * Orion reference Next.js configuration.
 *
 * - `cacheComponents` keeps every dynamic boundary explicit: pages touching
 *   cookies/db render their static shell and stream the authenticated part
 *   inside `<Suspense>` (see `src/app/(dashboard)/todos/page.tsx`).
 * - `ORION_STANDALONE=1` flips on `output: "standalone"` for the Docker
 *   deploy target (see `Dockerfile`); Vercel builds stay default.
 * - `.orion/mcp-lock.json` is statically imported (not fs-read) so the
 *   reviewed descriptor digests compile into the server bundle.
 */
const nextConfig: NextConfig = {
  cacheComponents: true,
  output: process.env.ORION_STANDALONE === "1" ? "standalone" : undefined,
};

export default nextConfig;
