import { parseSync } from "oxc-parser";
import type { ComponentInfo, InsertionSlot } from "./types";

/**
 * Task 12A STEP 1 — the oxc-parser AST indexer: static imports, exported
 * React components (+ prop keys), and the `InsertionSlot[]` landmarks
 * Task 12B's `orion patch` will surgically target.
 */

/** Shape of an oxc ESTree-style node we walk. */
type AstNode = {
  readonly type?: string;
  readonly start?: number;
  readonly [key: string]: unknown;
};

/** Safe `.name` read off an unknown AST field. */
function nodeName(value: unknown): string | undefined {
  if (value !== null && typeof value === "object" && "name" in (value as object)) {
    const name = (value as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return undefined;
}

/** Safe `.value` read off an unknown AST field. */
function nodeLiteralValue(value: unknown): unknown {
  if (value !== null && typeof value === "object" && "value" in (value as object)) {
    return (value as { value?: unknown }).value;
  }
  return undefined;
}

/** Recursively walks an AST subtree (plain-object nodes with a `type`). */
function* walk(node: unknown, seen: Set<object> = new Set<object>()): Generator<AstNode> {
  if (node === null || typeof node !== "object" || seen.has(node as object)) return;
  seen.add(node as object);
  const candidate = node as AstNode;
  if (typeof candidate.type === "string") {
    yield candidate;
  }
  for (const value of Object.values(candidate)) {
    if (Array.isArray(value)) {
      for (const entry of value) yield* walk(entry, seen);
    } else if (value !== null && typeof value === "object") {
      yield* walk(value, seen);
    }
  }
}

/** Reads a `className` attribute's literal text, when statically known. */
function jsxClassName(opening: AstNode): string | undefined {
  const attributes = (opening["attributes"] ?? []) as AstNode[];
  for (const attribute of attributes) {
    if (attribute.type !== "JSXAttribute") continue;
    const nameNode = attribute["name"] as AstNode | undefined;
    if (nodeName(nameNode) !== "className") continue;
    const value = attribute["value"] as AstNode | undefined;
    if (value?.type === "Literal" && typeof nodeLiteralValue(value) === "string") {
      return nodeLiteralValue(value) as string;
    }
    const container = value?.["expression"] as AstNode | undefined;
    if (container?.type === "Literal" && typeof nodeLiteralValue(container) === "string") {
      return nodeLiteralValue(container) as string;
    }
  }
  return undefined;
}

/** JSX element's tag name (member expressions keep the property). */
function jsxTagName(element: AstNode): string {
  const opening = element["openingElement"] as AstNode | undefined;
  const nameNode = opening?.["name"] as AstNode | undefined;
  if (nameNode?.type === "JSXIdentifier") return nodeName(nameNode) ?? "unknown";
  if (nameNode?.type === "JSXMemberExpression") {
    return nodeName(nameNode["property"]) ?? "unknown";
  }
  return "unknown";
}

/** The line/column of a byte offset (1-based). */
function lineColumn(
  lineStarts: readonly number[],
  offset: number,
): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((lineStarts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  const line = low + 1;
  const column = offset - (lineStarts[low] ?? 0) + 1;
  return { line, column };
}

/** PascalCase identifier test. */
function isPascalCase(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

/** Extracts prop keys from a destructured parameter's type annotation. */
function extractPropNames(
  params: readonly AstNode[],
  localTypes: Map<string, readonly string[]>,
): readonly string[] {
  const first = params[0];
  if (first === undefined) return [];
  const pattern = (first["left"] ?? first) as AstNode;
  const annotation = (first["typeAnnotation"] ?? {}) as AstNode;
  const typeNode = (annotation["typeAnnotation"] ?? {}) as AstNode;
  if (typeNode.type === "TSTypeReference") {
    const typeName = nodeName(typeNode["typeName"]);
    if (typeName !== undefined) {
      const fromLocal = localTypes.get(typeName);
      if (fromLocal !== undefined) return fromLocal;
    }
  }
  if (typeNode.type === "TSTypeLiteral") {
    const members = (typeNode["members"] ?? []) as AstNode[];
    return members
      .map((member) => nodeName(member["key"]) ?? nodeName(member["id"]))
      .filter((name): name is string => typeof name === "string");
  }
  if (pattern.type === "ObjectPattern") {
    const properties = (pattern["properties"] ?? []) as AstNode[];
    return properties
      .map((property) => nodeName(property["key"]))
      .filter((name): name is string => typeof name === "string");
  }
  return [];
}

/** Collects local `interface X` / `type X = { … }` member keys. */
function collectLocalTypes(program: AstNode): Map<string, readonly string[]> {
  const map = new Map<string, readonly string[]>();
  for (const statement of (program["body"] ?? []) as AstNode[]) {
    const declaration = statement["declaration"] as AstNode | undefined;
    const target = (declaration ?? statement) as AstNode;
    const isInterface = statement.type === "TSInterfaceDeclaration";
    const isTypeAlias = statement.type === "TSTypeAliasDeclaration";
    if (!isInterface && !isTypeAlias) continue;
    const name = nodeName(target["id"]) ?? nodeName(statement["id"]);
    const body = (target["body"] ?? {}) as AstNode;
    const members = (body["members"] ?? []) as AstNode[];
    if (name === undefined) continue;
    const keys = members
      .map((member) => nodeName(member["key"]) ?? nodeName(member["id"]))
      .filter((key): key is string => typeof key === "string");
    map.set(name, keys);
  }
  return map;
}

export interface IndexedFileFacts {
  readonly imports: readonly { readonly specifier: string; readonly resolved?: string }[];
  readonly components: readonly ComponentInfo[];
  readonly defaultExport?: string;
  readonly slots: readonly InsertionSlot[];
}

/** The slot-classification regex for layout containers. */
const CONTAINER_CLASS_RE = /\b(grid|flex|space-y|gap-)\b/;
/** Nav-array variable names. */
const NAV_NAME_RE = /^(nav|routes|links|sidebar)/i;

/**
 * Indexes one file with oxc-parser: static imports (resolved through the
 * injected `unrs-resolver`), exported React components + prop keys, the
 * default export, and the `InsertionSlot[]` landmarks.
 */
export function indexFileWithOxc(
  relPath: string,
  content: string,
  resolve?: (importerAbsPath: string, specifier: string) => string | undefined,
  absPath?: string,
): IndexedFileFacts {
  const parsed = parseSync(relPath, content);
  const program = parsed.program as unknown as AstNode;
  const statements = (program["body"] ?? []) as AstNode[];

  const lineStarts: number[] = [0];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === "\n") lineStarts.push(index + 1);
  }
  const pos = (node: AstNode | undefined): { line: number; column: number } =>
    lineColumn(lineStarts, typeof node?.start === "number" ? node.start : 0);

  const isClientFile = statements.some(
    (statement) =>
      statement.type === "ExpressionStatement" &&
      nodeLiteralValue(statement["expression"]) === "use client",
  );

  const localTypes = collectLocalTypes(program);
  const imports: { specifier: string; resolved?: string }[] = [];
  const components: ComponentInfo[] = [];
  let defaultExport: string | undefined;
  const slots: InsertionSlot[] = [];

  for (const statement of statements) {
    if (
      statement.type === "ImportDeclaration" &&
      typeof nodeLiteralValue(statement["source"]) === "string"
    ) {
      const specifier = nodeLiteralValue(statement["source"]) as string;
      const resolved =
        resolve !== undefined && absPath !== undefined ? resolve(absPath, specifier) : undefined;
      imports.push({ specifier, ...(resolved === undefined ? {} : { resolved }) });
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement["declaration"] as AstNode | undefined;
      defaultExport =
        declaration?.type === "Identifier" ? nodeName(declaration) : nodeName(declaration?.["id"]);
    }
    const declaration = statement["declaration"] as AstNode | undefined;
    if (
      statement.type === "ExportNamedDeclaration" &&
      declaration !== undefined &&
      declaration !== null
    ) {
      if (declaration.type === "FunctionDeclaration" && nodeName(declaration["id"]) !== undefined) {
        const name = nodeName(declaration["id"]) as string;
        if (isPascalCase(name)) {
          components.push({
            name,
            isClientComponent: isClientFile,
            propNames: extractPropNames((declaration["params"] ?? []) as AstNode[], localTypes),
          });
        }
      }
      if (declaration.type === "VariableDeclaration") {
        for (const entry of (declaration["declarations"] ?? []) as AstNode[]) {
          const name = nodeName(entry["id"]);
          if (name !== undefined && isPascalCase(name) && entry["init"] !== undefined) {
            const init = entry["init"] as AstNode | undefined;
            if (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") {
              components.push({
                name,
                isClientComponent: isClientFile,
                propNames: extractPropNames((init["params"] ?? []) as AstNode[], localTypes),
              });
            }
          }
        }
      }
    }
  }

  // ── InsertionSlot landmarks (JSX + nav arrays) ────────────────────────
  for (const statement of statements) {
    const declaration = statement["declaration"] as AstNode | undefined;
    const target = statement.type === "ExportNamedDeclaration" ? declaration : statement;
    if (target?.type !== "VariableDeclaration") continue;
    for (const entry of target["declarations"] as AstNode[]) {
      const name = nodeName(entry["id"]);
      if (name === undefined || !NAV_NAME_RE.test(name)) continue;
      const init = entry["init"] as AstNode | undefined;
      if (init?.type !== "ArrayExpression") continue;
      const elements = (init["elements"] ?? []) as AstNode[];
      const { line, column } = pos(entry["id"] as AstNode | undefined);
      slots.push({
        kind: "nav_array",
        file: relPath,
        line,
        column,
        tagName: name,
        childComponents: [],
        childCount: elements.length,
      });
    }
  }

  for (const node of walk(program)) {
    if (node.type !== "JSXElement") continue;
    const opening = node["openingElement"] as AstNode | undefined;
    const tagName = jsxTagName(node);
    const className = jsxClassName(opening as AstNode);
    const children = (node["children"] ?? []) as AstNode[];
    const jsxChildren = children.filter((child) => child.type === "JSXElement");
    if (tagName === "TabsList") {
      const { line, column } = pos(opening);
      slots.push({
        kind: "tabs_list",
        file: relPath,
        line,
        column,
        tagName,
        ...(className === undefined ? {} : { className }),
        childComponents: jsxChildren.map((child) => jsxTagName(child)),
        childCount: jsxChildren.length,
      });
      continue;
    }
    if (className !== undefined && CONTAINER_CLASS_RE.test(className) && jsxChildren.length >= 2) {
      const { line, column } = pos(opening);
      slots.push({
        kind: "jsx_container",
        file: relPath,
        line,
        column,
        tagName,
        className,
        childComponents: jsxChildren.map((child) => jsxTagName(child)),
        childCount: jsxChildren.length,
      });
    }
  }

  return {
    imports,
    components,
    ...(defaultExport === undefined ? {} : { defaultExport }),
    slots,
  };
}
