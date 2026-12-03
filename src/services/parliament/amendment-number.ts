/** @fileoverview Rectification suffixes for amendment display and exact lookup. */

/** Published AMELI revision labels, indexed by numeric revision. */
export const senatRevisionSuffixes = [
  '',
  ' rectifié',
  ' rectifié bis',
  ' rectifié ter',
  ' rectifié quater',
  ' rectifié quinquies',
  ' rectifié sexies',
  ' rectifié septies',
  ' rectifié octies',
  ' rectifié nonies',
  ' rectifié decies',
  ' rectifié undecies',
  ' rectifié duodecies',
  ' rectifié terdecies',
  ' rectifié quaterdecies',
  ' rectifié quindecies',
] as const;

const shortSuffixes = [' rect.', ' (rect)', ' (rect.)'];
const labels = [...senatRevisionSuffixes.slice(1), ...shortSuffixes];
const suffixPattern = new RegExp(
  `(?:${labels.map((label) => label.replace(/[().]/g, '\\$&')).join('|')}| rectifi[ée] \\(\\d+\\))$`,
  'iu',
);

/** Remove published revision markers while retaining the full identifying prefix and number. */
export function baseAmendmentNumber(input: string): string {
  return input.trim().replace(suffixPattern, '').toUpperCase();
}

const firstSpace = "instr(number, ' ')";
const suffix = `replace(lower(substr(number,${firstSpace})),'É','é')`;
const numericRevision = `substr(${suffix},12,length(${suffix})-12)`;
// Deterministic expression shared by the search and SQLite's expression index.
/** SQLite equality key for published display numbers, including legacy snapshot rows. */
export const amendmentNumberKey = `CASE
  WHEN ${firstSpace}>0 AND (
    ${suffix} IN (${labels.map((label) => `'${label}'`).join(',')})
    OR (${suffix} GLOB ' rectifié ([0-9]*)' AND ${numericRevision} NOT GLOB '*[^0-9]*')
  ) THEN upper(substr(number,1,${firstSpace}-1))
  ELSE upper(number)
END`;
