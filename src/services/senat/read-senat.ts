/**
 * @fileoverview Dispatch Sénat sources.
 * @module services/senat/read-senat
 */
import type { SourceBatch, SourceInput } from '../parliament/source-contract.js';
import { readAmeli } from './read-ameli.js';
import { readDosleg } from './read-dosleg.js';
import { readOdsen } from './read-odsen.js';

/** Stream one official source into batches compatible with the parliament mirror writer. */
export async function* readSenat(input: SourceInput): AsyncGenerator<SourceBatch> {
  if (input.sourceId !== 'sn-dosleg' && input.sourceId !== 'sn-ameli') {
    yield* readOdsen(input);
    return;
  }
  input.db.exec('PRAGMA temp_store = FILE');
  const created: string[] = [];
  try {
    if (input.sourceId === 'sn-dosleg') yield* readDosleg(input, created);
    else yield* readAmeli(input, created);
  } finally {
    for (const table of created.reverse()) input.db.exec(`DROP TABLE temp.${table}`);
  }
}
