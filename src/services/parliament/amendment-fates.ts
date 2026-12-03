/** @fileoverview Recognize the published fallen outcome in older mirror records. */
import type { Data } from './queries.js';

/** Official outcome label published by both chambers. */
export const fallenAmendmentLabel = 'Tombé';

/** Recover the missing classification without overriding a stored outcome. */
export function recoverFallenFate(row: Data, label: Data[string] | undefined): Data {
  return row.fate === null && label === fallenAmendmentLabel ? { ...row, fate: 'fell' } : row;
}
