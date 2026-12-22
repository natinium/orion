import { readFileSync, writeFileSync } from "node:fs";
import { Project, StructureKind, SyntaxKind } from "ts-morph";
import { OrionError } from "@orionstack/core";
import type { ArrayLiteralExpression, Node, SourceFile } from "ts-morph";

/**
 * Narrow ts-morph helpers for surgical user-file edits. These are the ONLY
 * sanctioned AST mutations Orion performs on user-owned files; everything
 * generated wholesale lives under `.orion/generated/`.
 */

/** Loads a file's text or throws a typed `CONFIG_INVALID`. */
function readOrThrow(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (cause) {
    throw new OrionError(`Could not read "${path}".`, {
      cause,
      code: "CONFIG_INVALID",
      details: { path },
    });
  }
}

/**
 * Adds a plugin registration to the `plugins` array inside the project's
 * `orion.config.ts`. Handles both inline array literals and a `const
 * plugins = [...]` identifier reference. Idempotent: a plugin with the same
 * `id` short-circuits. Returns `true` when the file changed.
 */
export function addPluginToConfig(configPath: string, pluginId: string): boolean {
  const original = readOrThrow(configPath);
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("orion.config.ts", original);

  const configCall = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((call) => call.getExpression().getText() === "defineOrionConfig");
  if (!configCall) {
    throw new OrionError(`No defineOrionConfig(...) call found in "${configPath}".`, {
      code: "CONFIG_INVALID",
      details: { configPath },
      fixCommand: "Declare the config with defineOrionConfig({ ... }) first.",
    });
  }

  const configObject = configCall
    .getArguments()[0]
    ?.asKindOrThrow(SyntaxKind.ObjectLiteralExpression);
  if (!configObject) {
    throw new OrionError(`defineOrionConfig(...) in "${configPath}" has no object argument.`, {
      code: "CONFIG_INVALID",
      details: { configPath },
    });
  }

  const pluginsProperty = configObject.getProperty("plugins");
  if (!pluginsProperty) {
    configObject.addProperty({
      initializer: "[]",
      kind: StructureKind.PropertyAssignment,
      name: "plugins",
    });
    return finish(configPath, original, sourceFile.getFullText());
  }

  const arrayLiteral = resolveArrayLiteral(sourceFile, pluginsProperty);
  if (!arrayLiteral) {
    throw new OrionError(`plugins in "${configPath}" is not an array literal or const reference.`, {
      code: "CONFIG_INVALID",
      details: { configPath },
      fixCommand: "Declare plugins as an array literal (possibly via a const).",
    });
  }

  const hasPlugin = arrayLiteral
    .getElements()
    .some((element) => element.getText().includes(`id: "${pluginId}"`));
  if (hasPlugin) {
    return false;
  }

  arrayLiteral.addElement(`defineOrionPlugin({ id: "${pluginId}", version: "1.0.0" })`);
  return finish(configPath, original, sourceFile.getFullText());
}

/**
 * Ensures `export * from "./<moduleName>";` exists in an index file.
 * Idempotent. Returns `true` when the file changed.
 */
export function exportSchemaInIndex(indexPath: string, moduleName: string): boolean {
  const original = readOrThrow(indexPath);
  const project = new Project({ useInMemoryFileSystem: true });
  const sourceFile = project.createSourceFile("index.ts", original);
  const targetSpecifier = `./${moduleName.replace(/^\.\//, "")}`;

  const exists = sourceFile
    .getExportDeclarations()
    .some((declaration) => declaration.getModuleSpecifierValue() === targetSpecifier);
  if (exists) {
    return false;
  }

  sourceFile.addExportDeclaration({ moduleSpecifier: targetSpecifier });
  return finish(indexPath, original, sourceFile.getFullText());
}

/** Persists the rewritten source only when it actually differs. */
function finish(path: string, original: string, rewritten: string): boolean {
  if (rewritten === original) {
    return false;
  }
  writeFileSync(path, rewritten, "utf8");
  return true;
}

/** Resolves the array literal behind a `plugins` property. */
function resolveArrayLiteral(
  sourceFile: SourceFile,
  pluginsProperty: Node,
): ArrayLiteralExpression | undefined {
  const propertyAssignment = pluginsProperty.asKind(SyntaxKind.PropertyAssignment);
  const shorthand = pluginsProperty.asKind(SyntaxKind.ShorthandPropertyAssignment);
  const name = propertyAssignment?.getName() ?? shorthand?.getName();
  if (!name) {
    return undefined;
  }

  // Inline array literal (`plugins: [ ... ]`), possibly `as const`-wrapped.
  const direct = unwrapArrayLiteral(propertyAssignment?.getInitializer());
  if (direct) {
    return direct;
  }
  // Identifier / shorthand reference (`plugins: plugins` or `plugins,`):
  // resolve the const declaration.
  const declaration = sourceFile.getVariableDeclaration(name);
  return unwrapArrayLiteral(declaration?.getInitializer());
}

/** Unwraps `[...]` or `[...] as const` into the array literal node. */
function unwrapArrayLiteral(initializer: Node | undefined): ArrayLiteralExpression | undefined {
  if (!initializer) {
    return undefined;
  }
  return (
    initializer.asKind(SyntaxKind.ArrayLiteralExpression) ??
    initializer
      .asKind(SyntaxKind.AsExpression)
      ?.getExpression()
      ?.asKind(SyntaxKind.ArrayLiteralExpression)
  );
}
