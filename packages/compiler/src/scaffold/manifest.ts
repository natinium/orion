import { ORION_NODE_ENGINE } from "@orionstack/core";

/**
 * Pinned scaffold manifest (Task 11A — recipe-driven composition).
 *
 * The init RECIPE CHAIN owns the dependency pins, scripts, and engines now
 * (tool knowledge lives in recipe documents). This module keeps ONLY the
 * pieces the compiler itself applies: the strict TypeScript compiler
 * options layered onto the official tsconfig, and the engines contract.
 */

/** Strict compiler options layered onto the official CNA tsconfig. */
export const ORION_TS_COMPILER_OPTIONS: Readonly<Record<string, unknown>> = {
  target: "ES2022",
  lib: ["DOM", "DOM.Iterable", "ES2022"],
  module: "ESNext",
  moduleResolution: "bundler",
  moduleDetection: "force",
  verbatimModuleSyntax: true,
  noUncheckedIndexedAccess: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noFallthroughCasesInSwitch: true,
  forceConsistentCasingInFileNames: true,
  types: ["node"],
};

/** The engines field every scaffolded app carries. */
export const BASE_ENGINES = { node: ORION_NODE_ENGINE } as const;
