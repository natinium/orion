import { existsSync } from "node:fs";
import { join } from "node:path";
import { Project, QuoteKind, SyntaxKind, type SourceFile, type JsxElement } from "ts-morph";
import { formatPathsWithOxfmt } from "../format";
import type { InsertionSlot } from "@orionstack/graph";

/**
 * Task 12B STEP 2 — the SURGICAL AST PATCHER: inserts one component/item
 * into a graph-discovered `InsertionSlot` landmark using ts-morph —
 **milliseconds, zero output tokens, zero whole-file overwrites.** Only the
 * target file is parsed and only the touched file is formatted.
 */

export interface PatchSlotOptions {
  readonly projectRoot: string;
  /** The discovered slots (from `@orionstack/graph`). */
  readonly slots: readonly InsertionSlot[];
  /** The component to insert (e.g. `KpiCard`). */
  readonly componentName: string;
  /** Import module specifier WITHOUT the alias prefix (e.g. `components/kpi-card`). */
  readonly componentModule?: string;
  /** Alias base from conventions (`@` default). */
  readonly alias?: string;
  /** Which slot to target: index into the filtered slot list (default 0). */
  readonly slotIndex?: number;
  /** Prepend instead of append (default: append at the end). */
  readonly prepend?: boolean;
  /** Bump `grid-cols-N` on the parent container (N+1) after insertion. */
  readonly bumpGridCols?: boolean;
  /** Self-closing JSX props (`title="Churn Rate" value="2.4%"`). */
  readonly jsxProps?: string;
  /** For `nav_array` slots: the href/label pair to insert. */
  readonly navEntry?: { readonly href: string; readonly label: string };
  readonly dryRun?: boolean;
  readonly diff?: boolean;
}

export interface PatchSlotResult {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly summary: string;
}

/** Picks the target slot (first matching kind, unless slotIndex overrides). */
function pickSlot(
  slots: readonly InsertionSlot[],
  slotIndex: number | undefined,
): InsertionSlot | undefined {
  if (slots.length === 0) return undefined;
  const index = slotIndex === undefined ? 0 : Math.min(slotIndex, slots.length - 1);
  return slots[index];
}

/** Bumps every `grid-cols-N` / `md:grid-cols-N` occurrence by one. */
function bumpGridColsIn(className: string): string {
  return className.replaceAll(
    /((?:[a-z:]+-)?grid-cols-)(\d+)/g,
    (_match, prefix: string, count: string) => `${prefix}${Number.parseInt(count, 10) + 1}`,
  );
}

/**
 * Patches one discovered slot with ts-morph surgery. Missing imports are
 * added cleanly with the repo's alias (skipped when already imported);
 * `nav_array` slots take an object literal; JSX slots take a self-closing
 * element with the caller's props.
 */
export function patchAstSlot(
  options: PatchSlotOptions,
  write: (relPath: string, content: string) => void,
): PatchSlotResult {
  const { projectRoot, slots, componentName } = options;
  const slot = pickSlot(slots, options.slotIndex);
  if (slot === undefined) {
    return {
      ok: false,
      files: [],
      summary: "no matching insertion slot found — run `orion inspect` to refresh",
    };
  }
  const targetPath = join(projectRoot, slot.file);
  if (!existsSync(targetPath)) {
    return { ok: false, files: [], summary: `slot file missing on disk: ${slot.file}` };
  }
  const alias = options.alias ?? "@";
  const project = new Project({
    useInMemoryFileSystem: false,
    manipulationSettings: { quoteKind: QuoteKind.Double },
  });
  const source = project.addSourceFileAtPath(targetPath);

  // ── Import (skipped when already present) ─────────────────────────────
  if (options.componentModule !== undefined) {
    const moduleSpecifier = `${alias}/${options.componentModule.replace(/^(src\/)?/, "")}`;
    const existing = source.getImportDeclaration((declaration) =>
      declaration
        .getModuleSpecifier()
        .getText()
        .includes(options.componentModule ?? ""),
    );
    if (existing === undefined) {
      source.addImportDeclaration({
        moduleSpecifier,
        namedImports: [componentName],
      });
    } else if (existing.getNamedImports().every((named) => named.getName() !== componentName)) {
      existing.addNamedImport(componentName);
    }
  }

  // ── Slot surgery ──────────────────────────────────────────────────────
  let summaryAction = "";
  if (slot.kind === "nav_array") {
    const arrayLiteral = findNavArrayLiteral(source, slot.tagName);
    if (arrayLiteral === undefined) {
      return {
        ok: false,
        files: [],
        summary: `nav array "${slot.tagName}" not found in ${slot.file}`,
      };
    }
    const entry = options.navEntry ?? {
      href: "/new",
      label: componentName || "New",
    };
    const literal = `{ href: ${JSON.stringify(entry.href)}, label: ${JSON.stringify(entry.label)} }`;
    if (options.prepend === true) {
      arrayLiteral.insertElement(0, literal);
    } else {
      arrayLiteral.addElement(literal);
    }
    summaryAction = `inserted { href, label } into ${slot.tagName} [${slot.childCount} -> ${slot.childCount + 1}]`;
  } else {
    const jsxContainer = findJsxContainer(source, slot);
    if (jsxContainer === undefined) {
      return {
        ok: false,
        files: [],
        summary: `container "<${slot.tagName} className=\"${slot.className ?? ""}\">" not found at ${slot.file}:${slot.line}`,
      };
    }
    const propsText = options.jsxProps ?? "";
    const jsx = propsText === "" ? `<${componentName} />` : `<${componentName} ${propsText} />`;
    // Task 12B STEP 2: grid-cols bump FIRST (the replaceWithText below
    // invalidates the node handle), then a text-splice INSIDE the matched
    // element — append inserts before `</tag>`, prepend right after the
    // opening tag — preserving the surrounding user JSX byte-for-byte.
    if (options.bumpGridCols === true && slot.className !== undefined) {
      const attribute = jsxContainer.getOpeningElement().getAttribute("className");
      const jsxAttribute = attribute?.asKind?.(SyntaxKind.JsxAttribute);
      const initializer = jsxAttribute?.getInitializer();
      if (initializer !== undefined) {
        const text = initializer.getText();
        const replaced = bumpGridColsIn(text);
        if (replaced !== text) {
          initializer.replaceWithText(replaced);
        }
      }
    }
    const original = jsxContainer.getText();
    const closing = jsxContainer.getClosingElement();
    const openTagEnd = jsxContainer.getOpeningElement().getEnd() - jsxContainer.getStart();
    const closingStart =
      closing === undefined ? original.length : closing.getStart() - jsxContainer.getStart();
    const insertion = options.prepend === true ? `\n      ${jsx}` : `\n      ${jsx}\n    `;
    const spliceAt = options.prepend === true ? openTagEnd : closingStart;
    const updatedText = original.slice(0, spliceAt) + insertion + original.slice(spliceAt);
    jsxContainer.replaceWithText(updatedText);
    summaryAction = `inserted <${componentName}${propsText === "" ? "" : ` ${propsText}`} /> into <${slot.tagName}> [${slot.childCount} -> ${slot.childCount + 1}]${options.bumpGridCols === true ? " + grid-cols bump" : ""}`;
  }

  const updated = source.getFullText();
  const relPath = slot.file;
  if (options.dryRun !== true && options.diff !== true) {
    write(relPath, updated);
    try {
      formatPathsWithOxfmt(projectRoot, [relPath]);
    } catch {
      // best-effort formatting.
    }
  }
  return { ok: true, files: [relPath], summary: summaryAction };
}

/** Finds the JSX container matching the slot's tag + line position. */
function findJsxContainer(source: SourceFile, slot: InsertionSlot): JsxElement | undefined {
  const line = slot.line;
  for (const element of source.getDescendantsOfKind(SyntaxKind.JsxElement)) {
    const startLine = element.getOpeningElement().getStartLineNumber();
    if (startLine === line) {
      return element;
    }
  }
  // Line drift tolerance: nearest element with the same tag within 5 lines.
  let best: JsxElement | undefined;
  let bestDistance = Number.MAX_SAFE_INTEGER;
  for (const element of source.getDescendantsOfKind(SyntaxKind.JsxElement)) {
    const name = element.getOpeningElement().getTagNameNode().getText();
    if (name !== slot.tagName) continue;
    const distance = Math.abs(element.getOpeningElement().getStartLineNumber() - line);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = element;
    }
  }
  return bestDistance <= 5 ? best : undefined;
}

/** Finds the top-level array literal for a nav-array slot. */
function findNavArrayLiteral(
  source: SourceFile,
  name: string,
): import("ts-morph").ArrayLiteralExpression | undefined {
  const declaration = source.getVariableDeclaration(name);
  if (declaration === undefined) return undefined;
  const initializer = declaration.getInitializer();
  if (initializer === undefined || !initializer.isKind(SyntaxKind.ArrayLiteralExpression)) {
    return undefined;
  }
  return initializer.asKindOrThrow(SyntaxKind.ArrayLiteralExpression);
}
