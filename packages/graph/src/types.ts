/**
 * @orionstack/graph — public contracts.
 *
 * Task 12A STEP 1: the fast embedded indexer. Perception is ZERO-AI:
 * `inspectProjectConventions` + `buildProjectGraph` answer "what does this
 * repo actually look like" in <100ms cold / <10ms warm so the decision
 * model never burns tokens guessing.
 */

/** How the repo installs packages (lockfile-first detection). */
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun";

/** App Router / Pages Router detection. */
export type RouterKind = "app" | "pages" | "mixed" | "none";

/** Tailwind major in use (v4 `@theme` vs v3 `tailwind.config`). */
export type TailwindVersion = "v4" | "v3" | "none";

/** The full brownfield convention matrix (Task 12A STEP 1). */
export interface ProjectConventions {
  /** Lockfile-first package manager detection (fallback: `packageManager` field). */
  readonly packageManager: PackageManager;
  /** Router style Next.js uses (or `none` for non-Next repos). */
  readonly router: RouterKind;
  /** The App Router base dir as a repo-relative path (`src/app` or `app`), or `undefined`. */
  readonly appDir?: string;
  /** Whether the repo nests application code under `src/`. */
  readonly srcDir: boolean;
  /** Is Next.js present at all? */
  readonly isNext: boolean;
  /** The first `compilerOptions.paths` alias base (`@` | `~` | `#`), defaulting to `@`. */
  readonly alias: string;
  /** Tailwind major in use. */
  readonly tailwind: TailwindVersion;
  /** An existing `components.json` (shadcn already initialized). */
  readonly hasShadcn: boolean;
  /** The existing shadcn config when present (style/base/css/aliases). */
  readonly shadcnConfig?: {
    readonly style?: string;
    readonly base?: string;
    readonly css?: string;
    readonly aliases?: Readonly<Record<string, string>>;
  };
  /** Directory holding the shadcn primitives (`<srcDir?>components/ui`). */
  readonly uiDir: string;
  /** Directory holding app components (`<srcDir?>components`). */
  readonly componentsDir: string;
  /** Directory holding shared lib code (`<srcDir?>lib`). */
  readonly libDir: string;
  /** Primitives already on disk (`button.tsx` → `"button"`). */
  readonly existingUiComponents: readonly string[];
  /** Custom components already on disk (non-ui). */
  readonly existingCustomComponents: readonly string[];
  /** Toolchain detection (which linter/formatter/test binaries exist). */
  readonly toolchain: {
    readonly oxlint: boolean;
    readonly eslint: boolean;
    readonly biome: boolean;
    readonly prettier: boolean;
    readonly oxfmt: boolean;
    readonly vitest: boolean;
    readonly playwright: boolean;
  };
  /** `package.json` `scripts` keys (lint/test/typecheck routing). */
  readonly scripts: Readonly<Record<string, string>>;
}

/** One indexed source file (post-parse facts). */
export interface IndexedFile {
  /** Repo-relative path. */
  readonly path: string;
  /** Content SHA-256 (incremental cache key). */
  readonly sha256: string;
  /** Static import specifiers with their RESOLVED repo-relative targets. */
  readonly imports: readonly { readonly specifier: string; readonly resolved?: string }[];
  /** Exported PascalCase React components. */
  readonly components: readonly ComponentInfo[];
  /** Default-exported local identifier (page components), when present. */
  readonly defaultExport?: string;
  /** App-Router route this file renders (`page.tsx` only), e.g. `/orders`. */
  readonly route?: string;
  /** JSX insertion landmarks discovered in this file. */
  readonly slots: readonly InsertionSlot[];
}

/** One exported React component. */
export interface ComponentInfo {
  readonly name: string;
  /** Carries the `"use client"` directive (or sits under a `"use client"` file). */
  readonly isClientComponent: boolean;
  /** Prop keys from the destructured typed parameter / matching local type. */
  readonly propNames: readonly string[];
}

/** One App-Router route. */
export interface RouteInfo {
  /** URL path (`/`, `/orders`, `/admin/analytics`). */
  readonly href: string;
  /** Repo-relative file rendering it. */
  readonly file: string;
}

/** Where a surgical AST patch (Task 12B `orion patch`) can insert. */
export interface InsertionSlot {
  readonly kind: "jsx_container" | "tabs_list" | "nav_array";
  readonly file: string;
  /** 1-based line / column of the element's opening tag. */
  readonly line: number;
  readonly column: number;
  /** HTML tag name (`div`, `section`, `TabsList`, …) or the array name. */
  readonly tagName: string;
  /** The container's `className`, when present. */
  readonly className?: string;
  /** Component names rendered among the children. */
  readonly childComponents: readonly string[];
  /** Number of JSX/array children. */
  readonly childCount: number;
}

/** The complete perception result. */
export interface ProjectGraphResult {
  readonly conventions: ProjectConventions;
  readonly routes: readonly RouteInfo[];
  readonly components: readonly ComponentInfo[];
  readonly insertionSlots: readonly InsertionSlot[];
  /** Highest-PageRank files (context packing order for the decision model). */
  readonly topCentralFiles: readonly string[];
  readonly stats: {
    readonly totalFiles: number;
    readonly parsedFiles: number;
    readonly cachedHits: number;
    readonly durationMs: number;
  };
}
