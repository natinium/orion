/**
 * @orionstack/core — the Orion kernel.
 *
 * Contracts, schemas, helpers, and constants shared by every Orion package.
 * Runtime code is 100% web-standard / platform-agnostic: only standard
 * `Headers`, `Request`, `Response`, `Uint8Array`, `URL`, and `Error` globals
 * are used — never `node:fs` or `node:path`.
 */

// Constants
export * from "./constants";

// Errors & results
export * from "./errors";

// Guards
export * from "./utils/squat-guard";

// Agent context (pure environment detection)
export * from "./utils/agent-context";

// Types
export * from "./types/context";
export * from "./types/infer";
export * from "./types/plugin";
export * from "./types/config";
export * from "./types/intent";
export * from "./types/adapters";
export * from "./types/recipe";
export * from "./types/worker";

// Schemas
export * from "./schemas/manifest";
export * from "./schemas/blueprint";
export * from "./schemas/recipe";
