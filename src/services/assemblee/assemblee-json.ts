/**
 * @fileoverview Decode the Assemblée JSON export's XML-derived values.
 * @module services/assemblee/assemblee-json
 */
export type AnObject = Record<string, unknown>;
export const chamber = 'assemblee' as const;
export const assembly = 'https://www.assemblee-nationale.fr';

/** Read an object, treating XML nil as empty for structural traversal. */
export function object(value: unknown): AnObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const fields = Object.fromEntries(Object.entries(value));
  return fields['@xsi:nil'] === 'true' || fields['@xsi:nil'] === true ? {} : fields;
}

/** Read a scalar directly or from a named XML text node. */
export function string(value: unknown): string | null {
  const scalar = typeof value === 'object' ? object(value)['#text'] : value;
  if (typeof scalar === 'number' && Number.isSafeInteger(scalar)) return String(scalar);
  return typeof scalar === 'string' && scalar.trim() ? scalar.trim() : null;
}

/** Keep the entire published text, including its outer whitespace. */
export function body(value: unknown): string | null {
  const scalar = typeof value === 'object' ? object(value)['#text'] : value;
  return typeof scalar === 'string' ? scalar : null;
}

/** Interpret XML's singleton and repeated nodes uniformly. */
export function list(value: unknown): unknown[] {
  const values = Array.isArray(value) ? value : [value];
  return values.filter(
    (item) => item != null && (typeof item !== 'object' || Object.keys(object(item)).length > 0),
  );
}

/** Parse a published integer without treating missing fields as zero. */
export function integer(value: unknown): number | null {
  const scalar = string(value);
  if (!scalar || !/^-?\d+$/.test(scalar)) return null;
  const number = Number(scalar);
  return Number.isSafeInteger(number) ? number : null;
}

/** Keep the source's calendar date across timezone-qualified timestamps. */
export function date(value: unknown): string | null {
  return string(value)?.match(/^\d{4}-\d{2}-\d{2}(?=$|[T+-])/)?.[0] ?? null;
}

/** Canonicalize Assemblée UIDs without converting digit sequences to numbers. */
export function uid(value: unknown): string | null {
  return string(value)?.toUpperCase() ?? null;
}

/** Reject a structurally missing or unexpected primary UID. */
export function requiredUid(value: unknown, pattern: RegExp, entity: string): string {
  const id = uid(value);
  if (!id || !pattern.test(id)) throw new Error(`Invalid Assemblée ${entity} UID.`);
  return id;
}

/** Interpret the XML boolean spelling without inventing a value for nil. */
export function boolean(value: unknown): number | null {
  if (value === true || value === 'true') return 1;
  if (value === false || value === 'false') return 0;
  return null;
}
