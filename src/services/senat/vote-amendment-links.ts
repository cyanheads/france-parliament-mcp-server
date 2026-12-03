/** @fileoverview Resolve Sénat roll calls to the filing considered at the sitting. */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { records } from '../parliament/queries.js';

const baseNumber = "coalesce(nullif(trim(json_extract(a.detail, '$.num')), ''), a.number)";
const sourceRevision = "trim(json_extract(a.detail, '$.rev'))";

// Both the staged linker and the legacy read path bind the same vote (v) and number (va).
const winner = `(
  WITH eligible AS MATERIALIZED (
    SELECT a.id,a.text_id,a.raw_fate,
      CASE WHEN ${sourceRevision} <> '' AND ${sourceRevision} NOT GLOB '*[^0-9]*'
        THEN CAST(${sourceRevision} AS INTEGER) END AS revision
    FROM amendments a
    WHERE v.chamber='senat' AND v.vote_link='date_seance'
      AND json_extract(v.detail,'$.sitting_date')=v.date
      AND a.chamber='senat' AND a.stage='séance'
      AND a.public_text_id=json_extract(v.detail,'$.amendable_text')
      AND a.dossier_id=v.dossier_id AND a.filing_date<=v.date
      AND ${baseNumber}=va.number COLLATE NOCASE
  ), ranked AS (
    SELECT id, dense_rank() OVER (ORDER BY revision DESC, (nullif(trim(raw_fate),'') IS NOT NULL) DESC) AS rank
    FROM eligible
  )
  SELECT CASE WHEN COUNT(*)=1 THEN MIN(id) END FROM ranked
  WHERE rank=1 AND (
    SELECT COUNT(*)=1 OR (COUNT(DISTINCT text_id)=1 AND COUNT(text_id)=COUNT(*) AND COUNT(revision)=COUNT(*))
    FROM eligible
  )
)`;

/** Materialize the same unambiguous links readers can resolve on older snapshots. */
export function linkSenatVoteAmendments(db: SqliteHandle): void {
  db.exec(`UPDATE vote_amendments AS va SET amendment_id=(
    SELECT ${winner} FROM votes v WHERE v.chamber='senat' AND v.id=va.vote_id
  ) WHERE va.chamber='senat'`);
}

/** Read published vote references and resolve unset Sénat links under the same snapshot pin. */
export function voteAmendments(db: SqliteHandle, voteId: string) {
  return records(
    db,
    `SELECT va.number,COALESCE(va.amendment_id,${winner}) AS amendment_id
      FROM vote_amendments va JOIN votes v ON v.chamber=va.chamber AND v.id=va.vote_id
      WHERE va.vote_id=? ORDER BY va.number`,
    voteId,
  );
}

/** Read the reverse relation, testing only legacy vote references that could name this filing. */
export function amendmentVotes(db: SqliteHandle, amendmentId: string) {
  return records(
    db,
    `SELECT v.id,v.date,v.title,v.official_url
      FROM vote_amendments va JOIN votes v ON v.chamber=va.chamber AND v.id=va.vote_id
      WHERE va.amendment_id=?
      UNION ALL
      SELECT v.id,v.date,v.title,v.official_url
      FROM amendments a
      CROSS JOIN votes v ON v.chamber='senat' AND v.dossier_id=a.dossier_id AND v.date>=a.filing_date
      CROSS JOIN vote_amendments va ON va.chamber='senat' AND va.vote_id=v.id
      WHERE a.id=? AND a.chamber='senat' AND a.stage='séance' AND va.amendment_id IS NULL
        AND va.number=${baseNumber} COLLATE NOCASE AND json_extract(v.detail,'$.amendable_text')=a.public_text_id
        AND ${winner}=a.id
      ORDER BY date,id`,
    amendmentId,
    amendmentId,
  );
}
