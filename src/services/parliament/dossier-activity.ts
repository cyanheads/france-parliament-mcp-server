/**
 * @fileoverview Project dated dossier activity for one pinned published generation.
 * @module services/parliament/dossier-activity
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import type { Coverage } from './queries.js';
import type { Chamber } from './source-contract.js';

interface DossierIdentity {
  chamber: Chamber;
  id: string;
}

interface DatedAct {
  date: string;
  event_id: string;
  label: string | null;
}

export interface DossierActivity extends DossierIdentity {
  last_date: string | null;
  last_stage: string | null;
  next_date: string | null;
  next_stage: string | null;
}

export interface DossierActivityProjection {
  corrections: DossierActivity[];
  cutoff: string;
}

const parisDate = new Intl.DateTimeFormat('sv-SE', {
  calendar: 'gregory',
  numberingSystem: 'latn',
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Resolve the limited set of dossiers whose stored maximum includes future acts. */
export function dossierActivity(db: SqliteHandle, publishedAt: string): DossierActivityProjection {
  const cutoff = parisDate.format(new Date(publishedAt));
  const affected = db
    .prepare<DossierIdentity>('SELECT chamber,id FROM dossiers WHERE last_date>?')
    .all(cutoff);
  if (affected.length === 0) return { cutoff, corrections: [] };

  const eventQuery =
    'SELECT event_id,date,label FROM dossier_events WHERE dossier_id=? AND chamber=?';
  const latest = db.prepare<DatedAct>(
    `${eventQuery} AND date<=? ORDER BY date DESC,ordinal DESC,event_id DESC LIMIT 1`,
  );
  const next = db.prepare<DatedAct>(
    `${eventQuery} AND date>? ORDER BY date,ordinal,event_id LIMIT 1`,
  );
  // Assemblée keeps the first labeled ancestor along a path as its stage.
  const assembleeStage = db.prepare<{ label: string }>(`
    WITH RECURSIVE parents(dossier_id,event_id,parent_id,label,depth) AS (
      SELECT dossier_id,event_id,parent_id,label,0 FROM dossier_events
      WHERE dossier_id=? AND chamber='assemblee' AND event_id=?
      UNION ALL
      SELECT e.dossier_id,e.event_id,e.parent_id,e.label,p.depth+1 FROM parents p
      JOIN dossier_events e ON e.dossier_id=p.dossier_id AND e.chamber='assemblee' AND e.event_id=p.parent_id
    )
    SELECT label FROM parents WHERE label IS NOT NULL ORDER BY depth DESC LIMIT 1
  `);
  function stage({ id, chamber }: DossierIdentity, event: DatedAct | undefined): string | null {
    if (!event) return null;
    if (chamber === 'senat') return event.label;
    return assembleeStage.get(id, event.event_id)?.label ?? null;
  }
  const corrections = affected.map((dossier): DossierActivity => {
    const previous = latest.get(dossier.id, dossier.chamber, cutoff);
    const upcoming = next.get(dossier.id, dossier.chamber, cutoff);
    return {
      ...dossier,
      last_date: previous?.date ?? null,
      last_stage: stage(dossier, previous),
      next_date: upcoming?.date ?? null,
      next_stage: stage(dossier, upcoming),
    };
  });
  return { cutoff, corrections };
}

/** Adjust observed dossier bounds without changing other families or chamber counts. */
export function dossierCoverage(
  db: SqliteHandle,
  { cutoff, corrections }: DossierActivityProjection,
  coverage: Coverage[],
): Coverage[] {
  if (corrections.length === 0) return coverage;
  const latestEligible = db.prepare<{ last_date: string }>(
    'SELECT last_date FROM dossiers WHERE chamber=? AND last_date<=? ORDER BY last_date DESC LIMIT 1',
  );
  return coverage.map((row) => {
    if (row.family !== 'dossiers' || !row.last_date || row.last_date <= cutoff) return row;
    let first = row.first_date && row.first_date <= cutoff ? row.first_date : null;
    let last = latestEligible.get(row.chamber, cutoff)?.last_date ?? null;
    for (const correction of corrections) {
      const date = correction.last_date;
      if (correction.chamber !== row.chamber || !date) continue;
      if (!first || date < first) first = date;
      if (!last || date > last) last = date;
    }
    return { ...row, first_date: first, last_date: last };
  });
}
