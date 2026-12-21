/**
 * Test-only stub for the `server-only` package.
 *
 * Vitest aliases `server-only` here (see `vitest.config.ts`) so server DAL
 * modules can be imported directly in unit tests — in production the real
 * package hard-fails any client-bundle import, which is the point.
 */
export {};
