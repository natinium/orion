/** Deterministic naming helpers for code generation. */

/** `next-web` → `NextWeb` */
export function pascal(input: string): string {
  return input
    .split("-")
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join("");
}

/** `next-web` → `nextWeb` */
export function camel(input: string): string {
  const pascalized = pascal(input);
  return pascalized.charAt(0).toLowerCase() + pascalized.slice(1);
}

/** `order-items` → `order_items` (drizzle table + column names). */
export function snake(input: string): string {
  return input.replaceAll("-", "_");
}

/** Naive pluralization used by the CRUD convention (`todo` → `todos`). */
export function pluralize(input: string): string {
  return input.endsWith("s") ? input : `${input}s`;
}

/**
 * Inverse of {@link pluralize} for the CRUD convention: a feature slug may
 * already be plural (`todos`, `invoices`) while tool names use the singular
 * (`create_todo`, `toggle_invoice`).
 */
export function singularize(input: string): string {
  return input.length > 1 && input.endsWith("s") ? input.slice(0, -1) : input;
}

/** Validates a generated-entity slug: lowercase kebab, starts with a letter. */
export function isValidSlug(input: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(input);
}
