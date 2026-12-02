/**
 * @fileoverview Resolve Assemblée amendment references in one SQLite generation.
 * @module services/parliament/assemblee-amendment-lookup
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { object } from '../assemblee/assemblee-json.js';
import type { AssembleeAmendmentLookup } from '../assemblee/normalize-assemblee-amendment.js';
import { organCode } from '../assemblee/normalize-assemblee-member.js';

/** Resolve names, dossiers and group abbreviations for standalone publications. */
export function assembleeAmendmentLookup(db: SqliteHandle): AssembleeAmendmentLookup {
  const dossier = db.prepare<{ dossier_id: string | null }>(
    "SELECT dossier_id FROM texts WHERE chamber = 'assemblee' AND id = ?",
  );
  const member = db.prepare<{ name: string | null }>(
    "SELECT name FROM members WHERE chamber = 'assemblee' AND id = ?",
  );
  const group = db.prepare<{ detail: string | null }>(
    "SELECT detail FROM organs WHERE chamber = 'assemblee' AND kind = 'GP' AND id = ?",
  );
  return {
    dossierForText: (id) => dossier.get(id)?.dossier_id ?? null,
    memberName: (id) => member.get(id)?.name ?? null,
    groupCode: (id) => {
      const detail = group.get(id)?.detail;
      return detail == null ? null : organCode(object(JSON.parse(detail)));
    },
  };
}
