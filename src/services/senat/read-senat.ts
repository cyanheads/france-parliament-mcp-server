/**
 * @fileoverview Dispatch Sénat sources and reconcile exact vote amendment links.
 * @module services/senat/read-senat
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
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

/** Match only one filing by sitting's dossier, explicit reading text, filing number, and public sitting stage. */
export function linkSenatVoteAmendments(db: SqliteHandle): void {
  db.exec(`
    UPDATE vote_amendments AS va SET amendment_id = (
      SELECT CASE WHEN COUNT(*) = 1 THEN MIN(a.id) END
      FROM votes v JOIN amendments a
        ON a.chamber = 'senat' AND a.public_text_id = json_extract(v.detail, '$.amendable_text')
        AND a.stage = 'séance' AND a.dossier_id = v.dossier_id
        AND coalesce(nullif(trim(json_extract(a.detail, '$.num')), ''), a.number) = va.number COLLATE NOCASE
        AND a.filing_date <= v.date
      WHERE v.chamber = 'senat' AND v.id = va.vote_id AND v.vote_link = 'date_seance'
        AND json_extract(v.detail, '$.sitting_date') = v.date
    ) WHERE va.chamber = 'senat'
  `);
}
