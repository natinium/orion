import type { OptionAdapter, UnifiedOption } from "../types";
import { toGoogleKey } from "../google-contract";
import {
  extractDecidableProperties,
  findInterfaceDeclarationFiles,
  loadDeclarationSourceFile,
} from "./dts-inspect";
import { resolvePackageRoot } from "../versions";
import {
  TANSTACK_FORM_FALLBACK_VERSION,
  TANSTACK_TABLE_FALLBACK_VERSION,
  resolveInstalledVersion,
} from "../versions";

/**
 * `TanStack Form` / `TanStack Table` option adapters — inspect the INSTALLED
 * `@tanstack/react-form` and `@tanstack/react-table` declaration trees with
 * `ts-morph`, extracting boolean properties, finite literal unions
 * (<= 32 members), and their REAL JSDoc descriptions.
 *
 * TanStack v9 scatters table flags across `TableOptions_*` feature
 * interfaces (row-sorting, row-selection, global-filtering, …), so the
 * adapter aggregates every feature interface and merges by property name.
 * Callbacks (`on*` / `get*`) and unbounded types are skipped — the decision
 * model never sees a flag Orion's emitter does not wire.
 */

/** Table feature flags the Task 10B `JsxTreeEmitter` wires into generated tables. */
export const WIRED_TABLE_KEYS: readonly string[] = [
  "enableSorting",
  "enableColumnFilters",
  "enableGlobalFilter",
  "enableRowSelection",
  "enableMultiRowSelection",
  "enableHiding",
];

/** Form options the emitter wires into generated forms. */
export const WIRED_FORM_KEYS: readonly string[] = [];

interface ExtractedProperty {
  readonly name: string;
  readonly kind: "boolean" | "choice";
  readonly jsdoc: string | undefined;
  readonly choices: readonly string[] | undefined;
}

/**
 * Aggregates decidable properties from every `TableOptions_*` feature
 * interface across the installed `@tanstack/table-core` declaration tree.
 */
function extractTableProperties(projectRoot: string): readonly ExtractedProperty[] {
  const reactTableRoot = resolvePackageRoot(projectRoot, "@tanstack/react-table");
  if (reactTableRoot === undefined) {
    return [];
  }
  const tableCoreRoot = resolvePackageRoot(projectRoot, "@tanstack/table-core", reactTableRoot);
  const searchRoot = tableCoreRoot ?? reactTableRoot;
  const files = findInterfaceDeclarationFiles(searchRoot, /interface TableOptions_/);
  const byName = new Map<string, ExtractedProperty>();
  for (const file of files) {
    const sourceFile = loadDeclarationSourceFile(file);
    for (const declaration of sourceFile.getInterfaces()) {
      if (!declaration.getName().startsWith("TableOptions_")) {
        continue;
      }
      for (const property of extractDecidableProperties(sourceFile, declaration.getName())) {
        if (!byName.has(property.name)) {
          byName.set(property.name, property);
        }
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Aggregates decidable properties from the installed `FormOptions`. */
function extractFormProperties(projectRoot: string): readonly ExtractedProperty[] {
  const reactFormRoot = resolvePackageRoot(projectRoot, "@tanstack/react-form");
  if (reactFormRoot === undefined) {
    return [];
  }
  const formCoreRoot = resolvePackageRoot(projectRoot, "@tanstack/form-core", reactFormRoot);
  const searchRoot = formCoreRoot ?? reactFormRoot;
  const files = findInterfaceDeclarationFiles(searchRoot, /interface FormOptions\b/);
  const byName = new Map<string, ExtractedProperty>();
  for (const file of files) {
    const sourceFile = loadDeclarationSourceFile(file);
    for (const property of extractDecidableProperties(sourceFile, "FormOptions")) {
      if (!byName.has(property.name)) {
        byName.set(property.name, property);
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function toUnifiedOptions(
  properties: readonly ExtractedProperty[],
  spec: {
    readonly prefix: string;
    readonly library: "tanstack-form" | "tanstack-table";
    readonly version: string;
    readonly category: "region_form" | "region_table";
    readonly wiredKeys: readonly string[];
  },
): UnifiedOption[] {
  return properties.map((property): UnifiedOption => {
    const isWired = spec.wiredKeys.includes(property.name);
    const base = {
      key: toGoogleKey(`${spec.prefix}.${property.name}`),
      library: spec.library,
      libraryVersion: spec.version,
      category: spec.category,
      instructions: `Decidable TanStack option ${spec.prefix}.${property.name}, reflected from the installed package declaration${
        property.jsdoc === undefined ? "" : `: ${property.jsdoc}`
      }.`,
      defaultValue: false,
      compilerSupported: isWired,
    };
    if (property.kind === "boolean") {
      return {
        ...base,
        kind: "boolean" as const,
        criteria: {
          true: `enable ${property.name}`,
          false: `disable ${property.name}`,
        },
      };
    }
    return {
      ...base,
      kind: "choice" as const,
      criteria: Object.fromEntries(
        (property.choices ?? []).map((choice) => [choice, `${property.name}: ${choice}`]),
      ),
      defaultValue: property.choices?.[0] ?? false,
    };
  });
}

function extractTableOptions(projectRoot: string): UnifiedOption[] {
  const properties = extractTableProperties(projectRoot);
  if (properties.length === 0) {
    return [];
  }
  const version =
    resolveInstalledVersion(projectRoot, "@tanstack/react-table") ??
    TANSTACK_TABLE_FALLBACK_VERSION;
  return toUnifiedOptions(properties, {
    prefix: "table",
    library: "tanstack-table",
    version,
    category: "region_table",
    wiredKeys: WIRED_TABLE_KEYS,
  });
}

function extractFormOptions(projectRoot: string): UnifiedOption[] {
  const properties = extractFormProperties(projectRoot);
  if (properties.length === 0) {
    return [];
  }
  const version =
    resolveInstalledVersion(projectRoot, "@tanstack/react-form") ?? TANSTACK_FORM_FALLBACK_VERSION;
  return toUnifiedOptions(properties, {
    prefix: "form",
    library: "tanstack-form",
    version,
    category: "region_form",
    wiredKeys: WIRED_FORM_KEYS,
  });
}

/** The TanStack Table `OptionAdapter`. */
export function createTanstackTableAdapter(): OptionAdapter {
  return {
    id: "tanstack-table",
    async extract(projectRoot: string): Promise<UnifiedOption[]> {
      return extractTableOptions(projectRoot);
    },
  };
}

/** The TanStack Form `OptionAdapter`. */
export function createTanstackFormAdapter(): OptionAdapter {
  return {
    id: "tanstack-form",
    async extract(projectRoot: string): Promise<UnifiedOption[]> {
      return extractFormOptions(projectRoot);
    },
  };
}
