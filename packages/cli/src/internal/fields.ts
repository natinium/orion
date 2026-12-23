import { EXIT_CODES, OrionError } from "@orionstack/core";
import type { OrionFeatureCrudBlueprint } from "@orionstack/core";

/**
 * Parser for the `--fields` grammar of `orion g feature`:
 *
 *   title:text,nickname:text?,amountCents:integer,status:enum(open|paid),dueAt:timestamp
 *
 * `?` marks an optional field; `enum` requires its parenthesized value list.
 * Everything else is a validation error with a copy-pasteable fix command —
 * never a silent guess.
 */

/** Field types the generated CRUD stack supports. */
const FIELD_TYPES = new Set(["boolean", "enum", "integer", "text", "timestamp"]);

/**
 * Field names may be snake_case or camelCase — the compiler normalizes to
 * both forms (`camelName` / `snakeName`) exactly like the blueprint schema.
 */
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

const FIELD_GRAMMAR_EXAMPLE =
  'orion g feature <name> --fields "title:text,amountCents:integer,status:enum(open|paid)"';

/** One parsed `--fields` entry (validated shape, pre-blueprint). */
export interface ParsedField {
  readonly enumValues?: readonly string[];
  readonly name: string;
  readonly required: boolean;
  readonly type: OrionFeatureCrudBlueprint["fields"][number]["type"];
}

function invalidField(token: string, reason: string): OrionError {
  return new OrionError(`Invalid --fields entry "${token}": ${reason}`, {
    code: "CONFIG_INVALID",
    details: { token },
    exitCode: EXIT_CODES.VALIDATION_OR_MISSING_FLAGS,
    fixCommand: FIELD_GRAMMAR_EXAMPLE,
  });
}

/** Parses the compact fields grammar into typed blueprint fields. */
export function parseFields(spec: string | undefined): ParsedField[] {
  if (spec === undefined || spec.trim() === "") {
    return [];
  }
  return spec.split(",").flatMap((rawToken) => {
    const token = rawToken.trim();
    if (token === "") {
      return [];
    }

    const match =
      /^([a-zA-Z][a-zA-Z0-9_]*):(text|integer|boolean|enum|timestamp)(\?)?(?:\(([^()]*)\))?$/.exec(
        token,
      );
    if (match === null) {
      const namePart = token.split(":")[0] ?? token;
      if (!FIELD_NAME_PATTERN.test(namePart)) {
        throw invalidField(token, "field names must be snake_case or camelCase identifiers");
      }
      if (!token.includes(":")) {
        throw invalidField(token, "missing ':<type>' suffix");
      }
      const typePart = token.split(":")[1] ?? "";
      const bareType = typePart.replace(/[?(].*$/, "");
      if (!FIELD_TYPES.has(bareType)) {
        throw invalidField(
          token,
          `unknown type "${bareType}" (expected text|integer|boolean|enum|timestamp)`,
        );
      }
      if (bareType === "enum" && !token.includes("(")) {
        throw invalidField(token, 'enum fields must declare values like "status:enum(open|paid)"');
      }
      throw invalidField(token, "does not match the fields grammar");
    }

    const [, name, type, optional, enumValues] = match;
    const field: ParsedField = {
      name: name ?? token,
      required: optional !== "?",
      type: (type ?? "text") as ParsedField["type"],
    };
    if (field.type === "enum") {
      const values = (enumValues ?? "")
        .split("|")
        .map((value) => value.trim())
        .filter((value) => value !== "");
      if (values.length === 0) {
        throw invalidField(token, 'enum fields must declare values like "status:enum(open|paid)"');
      }
      return [{ ...field, enumValues: values }];
    }
    if (enumValues !== undefined) {
      throw invalidField(token, "only enum fields accept a parenthesized value list");
    }
    return [field];
  });
}
