import { ORION_NODE_ENGINE } from "@orionstack/core";

/**
 * Pinned scaffold manifest (Task 10D STEP 1).
 *
 * The OFFICIAL `create-next-app` output is layered with exactly these
 * mutations — the pipeline-required pins, scripts, and strict TS options.
 * Versions mirror `PINNED_VERSIONS`/`templates` history and are CI-proven.
 */

/** npm dependencies every Orion canvas ships (exact pins, zero lock-in). */
export const BASE_DEPENDENCIES: Readonly<Record<string, string>> = {
  "class-variance-authority": "0.7.1",
  clsx: "2.1.1",
  "lucide-react": "1.94.0",
  "tailwind-merge": "3.7.3",
};

/** npm devDependencies layered onto the official scaffold (tooling). */
export const BASE_DEV_DEPENDENCIES: Readonly<Record<string, string>> = {
  "@testing-library/dom": "10.4.2",
  "@testing-library/jest-dom": "6.10.0",
  "@testing-library/react": "16.3.3",
  "@types/node": "24.19.5",
  "@types/react": "19.3.4",
  "@types/react-dom": "19.3.0",
  "@vitejs/plugin-react": "6.3.1",
  jsdom: "31.3.0",
  oxfmt: "0.83.0",
  oxlint: "1.98.0",
  "oxlint-tsgolint": "7.1.2000",
  typescript: "7.1.2",
  vitest: "5.1.2",
};

/** Pipeline-required version pins applied over the official scaffold deps. */
export const PIPELINE_VERSION_OVERRIDES: Readonly<Record<string, string>> = {
  // The official CNA pins tailwind 4.3.3 with the turbopack loader; bump the
  // patch to the pipeline-proven 4.3.5 while keeping the official wiring.
  tailwindcss: "4.3.5",
  "@tailwindcss/turbopack": "4.3.5",
};

/** npm devDependencies REMOVED from the official scaffold (oxlint replaces ESLint). */
export const REMOVED_OFFICIAL_DEVDEPS: readonly string[] = ["eslint", "eslint-config-next"];

/** package.json scripts the canvas ships (official dev/build/start kept). */
export const BASE_SCRIPTS: Readonly<Record<string, string>> = {
  dev: "next dev",
  build: "next build",
  start: "next start",
  typecheck: "tsc --noEmit",
  lint: "oxlint --type-aware .",
  format: "oxfmt .",
  "format:check": "oxfmt --check .",
  test: "vitest run",
};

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
