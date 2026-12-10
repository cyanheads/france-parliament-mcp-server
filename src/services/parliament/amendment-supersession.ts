/** @fileoverview Identify later Sénat filings while preserving historical detail IDs. */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { amendmentNumberKeySql } from './amendment-number.js';
import { hasTable } from './queries.js';
import { senatRevisionSql } from './schema.js';

/** A tied highest revision proves supersession but leaves the replacement ID unknown. */
export function supersession(db: SqliteHandle, id: string) {
  if (
    hasTable(db, 'superseded_amendments') &&
    !db.prepare('SELECT 1 FROM superseded_amendments WHERE id=?').get(id)
  )
    return;

  // A published number recurs across texts. Only filings on this internal text can supersede it.
  const [latest, next] = db
    .prepare<{ id: string; rev: number }>(`
    SELECT peer.id,${senatRevisionSql('peer')} AS rev
    FROM amendments current
    JOIN amendments peer INDEXED BY amendments_by_text_id_filing_date ON peer.text_id=current.text_id
    WHERE current.id=? AND current.text_id<>'' AND trim(current.number)<>''
      AND peer.chamber='senat' AND trim(peer.number)<>''
      AND (${amendmentNumberKeySql('peer.number')})=(${amendmentNumberKeySql('current.number')})
      AND ${senatRevisionSql('peer')}>${senatRevisionSql('current')}
    ORDER BY rev DESC
    LIMIT 2
  `)
    .all(id);
  if (!latest) return;
  return latest.rev === next?.rev
    ? { superseded: true }
    : { superseded: true, superseded_by: latest.id };
}
