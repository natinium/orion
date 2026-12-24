import type { NextConfig } from "next";

/**
 * Clean standard Next.js 16 configuration: Turbopack dev by default, zero
 * experimental flags, zero deprecation warnings. Orion's decision loop and
 * option adapters mutate this file only through the compiler's config
 * mutator — never by hand-written boilerplate.
 */
const nextConfig: NextConfig = {};

export default nextConfig;
