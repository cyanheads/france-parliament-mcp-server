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

const foldedSenatSuffixes = senatRevisionSuffixes
  .slice(1)
  .map((label) => label.replaceAll('é', 'e'));
const foldedSenatShortSuffixes = senatRevisionSuffixes
  .slice(1)
  .map((label) => label.replace('rectifié', 'rect.'));
const foldedAssembleeFixedSuffixes = [
  ' (rect)',
  ' (rect.)',
  ' (1er rect)',
  ' (1er rect.)',
  ' (1ere rect)',
  ' (1ere rect.)',
  ' (1re rect)',
  ' (1re rect.)',
] as const;
const foldedLabels = [
  ...foldedSenatSuffixes,
  ...foldedSenatShortSuffixes,
  ...foldedAssembleeFixedSuffixes,
];
const foldedLabelSet = new Set<string>(foldedLabels);
const ordinalSuffixPattern = /^ \([1-9]\d*(?:eme|e) rect\.?\)$/;
const numericRevisionPattern = /^ rectifie \(\d+\)$/;

function asciiUpper(value: string): string {
  return value.replace(/[a-z]/g, (char) => char.toUpperCase());
}

function foldSuffix(value: string): string {
  return value.replace(/[A-Z]/g, (char) => char.toLowerCase()).replace(/[ÉéÈè]/g, 'e');
}

/** Remove published revision markers while retaining the full identifying prefix and number. */
export function baseAmendmentNumber(input: string): string {
  const trimmed = input.trim();
  const space = trimmed.indexOf(' ');
  if (space > 0) {
    const tail = foldSuffix(trimmed.slice(space));
    if (
      foldedLabelSet.has(tail) ||
      ordinalSuffixPattern.test(tail) ||
      numericRevisionPattern.test(tail)
    )
      return asciiUpper(trimmed.slice(0, space));
  }
  return asciiUpper(trimmed);
}

const foldedLabelsSql = foldedLabels.map((label) => `'${label}'`).join(',');
const ordinalEndingsSql = "'eme rect)','eme rect.)','e rect)','e rect.)'";

/** Deterministic SQLite expression shared by search filters, expression indexes, and revision grouping. */
export function amendmentNumberKeySql(column: string): string {
  const firstSpace = `instr(${column}, ' ')`;
  const folded = `replace(replace(replace(replace(lower(substr(${column},${firstSpace})),'É','e'),'é','e'),'È','e'),'è','e')`;
  return `CASE
  WHEN ${firstSpace}>0 AND (
    ${folded} IN (${foldedLabelsSql})
    OR (${folded} GLOB ' ([1-9]*' AND ltrim(substr(${folded},3),'0123456789') IN (${ordinalEndingsSql}))
    OR (${folded} GLOB ' rectifie ([0-9]*' AND ltrim(substr(${folded},12),'0123456789')=')')
  ) THEN upper(substr(${column},1,${firstSpace}-1))
  ELSE upper(${column})
END`;
}

/** SQLite equality key for published display numbers, including legacy snapshot rows. */
export const amendmentNumberKey = amendmentNumberKeySql('number');
