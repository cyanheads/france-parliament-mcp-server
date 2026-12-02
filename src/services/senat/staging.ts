/**
 * @fileoverview Keyset batches and counted skips over staged Sénat source tables.
 * @module services/senat/staging
 */
import {
  batch,
  type SourceBatch,
  type SourceInput,
  type SourceRow,
  type Table,
} from '../parliament/source-contract.js';

/** Yield rows from a projection ordered by an increasing SQLite rowid. */
export function* emit<T extends Table>(
  input: SourceInput,
  table: T,
  query: string,
  normalize?: (row: SourceRow<T>) => void,
): Generator<SourceBatch> {
  const statement = input.db.prepare<SourceRow<T> & { cursor: number }>(query);
  let cursor = 0;
  for (;;) {
    input.signal.throwIfAborted();
    const rows = statement.all(cursor);
    if (!rows.length) return;
    const result = rows.map(({ cursor: key, ...columns }) => {
      cursor = key;
      const row: SourceRow<T> = { chamber: 'senat', ...columns };
      normalize?.(row);
      return row;
    });
    yield batch(input, table, result) as SourceBatch;
  }
}

/** Report rows left without a known lookup or valid upstream key. */
export function countSkipped(input: SourceInput, reason: string, from: string) {
  const count = input.db
    .prepare<{ count: number }>(`SELECT count(*) AS count FROM ${from}`)
    .get()?.count;
  if (count) input.skip(reason, count);
}

/** Generate a SQLite JSON object preserving the named source fields. */
export function sourceDetail(alias: string, fields: string) {
  return `json_object(${fields
    .split(' ')
    .map((field) => `'${field}', ${alias}."${field}"`)
    .join(', ')})`;
}
