/**
 * @fileoverview Search merged dossiers and reconstruct the texts, readings and votes of both chambers.
 * @module services/parliament/dossier-queries
 */
import {
  list as assembleeList,
  object as assembleeObject,
  string as assembleeString,
  uid as assembleeUid,
} from '../assemblee/assemblee-json.js';
import { isCanonicalProcedure } from '../assemblee/normalize-assemblee-dossier.js';
import type { DossierActivity } from './dossier-activity.js';
import { dossierId, invalid, linkedIds } from './identifiers.js';
import {
  type Data,
  type DbRow,
  Filters,
  hasTable,
  page,
  readDossierFamily,
  record,
  records,
  whereIn,
} from './queries.js';
import { tokens } from './text.js';

interface DossierSearch {
  from_date?: string | undefined;
  limit: number;
  offset: number;
  origin?: string | undefined;
  procedure?: string | undefined;
  query?: string | undefined;
  state?: string | undefined;
  to_date?: string | undefined;
}

const listing = `(WITH activity(cutoff, corrections) AS MATERIALIZED (VALUES (?,?)),
corrected AS NOT MATERIALIZED (
  SELECT d.rowid,d.*,
    CASE WHEN d.last_date>(SELECT cutoff FROM activity)
      THEN json_extract((SELECT corrections FROM activity), '$.' || d.chamber || '.' || json_quote(d.id))
    END correction
  FROM dossiers d
), projected AS NOT MATERIALIZED (
  SELECT d.*,
    CASE WHEN correction IS NULL THEN d.last_date ELSE json_extract(correction,'$.last_date') END act_date,
    CASE WHEN correction IS NULL THEN d.last_stage ELSE json_extract(correction,'$.last_stage') END act_stage,
    json_extract(correction,'$.next_date') next_date,json_extract(correction,'$.next_stage') next_stage
  FROM corrected d
)
SELECT d.id,d.chamber,d.title,d.origin,d.procedure,d.official_url,
  CASE WHEN d.chamber='assemblee' THEN d.id END assemblee_id,CASE WHEN d.chamber='senat' THEN d.id ELSE s.id END senat_id,
  coalesce(b.link_source,'none') link_source,
  coalesce(CASE WHEN d.state='promulgated' THEN d.promulgation_date END,CASE WHEN s.state='promulgated' THEN s.promulgation_date END) promulgation_date,
  coalesce(d.jo_number,s.jo_number) jo_number,
  CASE WHEN d.state='promulgated' OR s.state='promulgated' THEN 'promulgated' WHEN s.state='adopted' THEN 'adopted' WHEN d.state='rejected' AND s.state='in_progress' THEN 'in_progress' ELSE coalesce(d.state,s.state) END state,
  CASE WHEN coalesce(s.act_date,'')>coalesce(d.act_date,'') THEN s.act_date ELSE d.act_date END last_date,
  CASE WHEN coalesce(s.act_date,'')>coalesce(d.act_date,'') THEN s.act_stage ELSE d.act_stage END last_stage,
  CASE WHEN d.next_date IS NULL OR s.next_date<d.next_date THEN s.next_date ELSE d.next_date END next_date,
  CASE WHEN d.next_date IS NULL OR s.next_date<d.next_date THEN s.next_stage ELSE d.next_stage END next_stage,
  CASE WHEN d.chamber='assemblee' THEN trim(CAST(coalesce(
    json_extract(d.detail,'$.procedureParlementaire.code."#text"'),
    json_extract(d.detail,'$.procedureParlementaire.code')
  ) AS TEXT)) END assemblee_procedure_code,
  CASE WHEN d.chamber='senat' THEN json_extract(d.detail,'$.typloicod')
    ELSE json_extract(s.detail,'$.typloicod') END senat_procedure_code,
  d.rowid first_row,s.rowid second_row FROM projected d LEFT JOIN dossier_bridge b ON b.an_id=d.id LEFT JOIN projected s ON s.chamber='senat' AND s.id=b.sn_id
  WHERE d.chamber='assemblee' OR NOT EXISTS(SELECT 1 FROM dossier_bridge paired WHERE paired.sn_id=d.id)) merged`;

export function searchDossiers(input: DossierSearch) {
  return readDossierFamily((db, { cutoff, corrections }) => {
    const f = new Filters();
    if (input.query) {
      const words = tokens(input.query);
      if (!words.length) invalid('query', 'Use at least one French title word.');
      const phrase = words.map((w) => `"${w}"`).join(' AND ');
      f.add(
        '(first_row IN (SELECT rowid FROM dossiers_fts WHERE dossiers_fts MATCH ?) OR second_row IN (SELECT rowid FROM dossiers_fts WHERE dossiers_fts MATCH ?))',
        phrase,
        phrase,
      );
    }
    f.eq('origin', input.origin);
    if (input.procedure) {
      const procedure = input.procedure;
      // Validate against the same generation that supplies the page. Earlier mirrors already retain the source codes in detail.
      const alias = db
        .prepare<{ chamber: 'assemblee' | 'senat' }>(
          "SELECT chamber FROM reference_values WHERE topic='procedures' AND code=?",
        )
        .get(procedure);
      if (alias?.chamber === 'assemblee') {
        f.add('(procedure=? OR assemblee_procedure_code=?)', procedure, procedure);
      } else if (alias?.chamber === 'senat') {
        f.add(
          '(procedure=? OR senat_procedure_code=?)',
          procedure,
          procedure.slice('typloi:'.length),
        );
      } else {
        if (
          !isCanonicalProcedure(procedure) &&
          !db.prepare('SELECT 1 FROM dossiers WHERE procedure=? LIMIT 1').get(procedure)
        ) {
          invalid(
            'procedure',
            'Unknown dossier procedure code.',
            'Call frparl_list_reference with topic procedures for procedure codes, or use a procedure value returned by frparl_search_dossiers.',
          );
        }
        f.eq('procedure', procedure);
      }
    }
    f.eq('state', input.state);
    f.dates('last_date', input.from_date, input.to_date);
    const adjusted = {
      assemblee: Object.create(null) as Record<string, DossierActivity>,
      senat: Object.create(null) as Record<string, DossierActivity>,
    };
    for (const correction of corrections) adjusted[correction.chamber][correction.id] = correction;
    return page(
      db,
      'id,chamber,assemblee_id,senat_id,title,origin,procedure,state,last_stage,last_date,next_stage,next_date,promulgation_date,jo_number,link_source,official_url',
      listing,
      f,
      'last_date DESC,id',
      input.offset,
      input.limit,
      [cutoff, JSON.stringify(adjusted)],
    );
  });
}

export const dossierSections = ['dossiers', 'timeline', 'texts', 'event_texts', 'votes'] as const;
type DossierSection = (typeof dossierSections)[number];
export const timelineDetails = ['compact', 'full'] as const;
export type TimelineDetail = (typeof timelineDetails)[number];

function assembleeTimelineFields(detail: Record<string, unknown>): Data {
  const derived: Data = {};
  const statut = assembleeObject(detail.statutConclusion);
  const conclusion = assembleeString(statut.libelle);
  const conclusionCode = assembleeString(statut.fam_code);
  if (conclusion) derived.conclusion = conclusion;
  if (conclusionCode) derived.conclusion_code = conclusionCode;
  const voteIds = new Set<string>();
  for (const ref of assembleeList(assembleeObject(detail.voteRefs).voteRef)) {
    const id = assembleeUid(ref);
    if (id) voteIds.add(id);
  }
  if (voteIds.size) derived.vote_ids = [...voteIds];
  return derived;
}

function projectTimelineRow(row: DbRow, timelineDetail: TimelineDetail): Data {
  if (timelineDetail === 'compact') {
    const derived =
      row.chamber === 'assemblee' && typeof row.detail === 'string'
        ? assembleeTimelineFields(assembleeObject(JSON.parse(row.detail)))
        : {};
    return {
      event_id: row.event_id ?? null,
      chamber: row.chamber ?? null,
      parent_id: row.parent_id ?? null,
      date: row.date ?? null,
      code: row.code ?? null,
      label: row.label ?? null,
      organ_id: row.organ_id ?? null,
      ...derived,
    };
  }
  const full = record(row);
  if (row.chamber !== 'assemblee') return full;
  return { ...full, ...assembleeTimelineFields(full) };
}

export function getDossier(
  value: string,
  sections: readonly DossierSection[] = dossierSections,
  timelineDetail: TimelineDetail = 'full',
) {
  return readDossierFamily((db, { corrections }) => {
    const id = dossierId(db, value);
    const ids = linkedIds(db, 'dossier', id);
    const list = whereIn(ids);
    if (!db.prepare(`SELECT 1 FROM dossiers WHERE id IN (${list}) LIMIT 1`).get(...ids))
      return { found: false, dossier: null };

    const selected = new Set(sections);
    const bridge = db
      .prepare<{ link_source: string }>(
        'SELECT link_source FROM dossier_bridge WHERE an_id=? OR sn_id=?',
      )
      .get(id, id);
    const dossier: Data = {
      id,
      link_source: bridge?.link_source ?? 'none',
    };
    if (selected.has('dossiers')) {
      dossier.dossiers = records(
        db,
        `SELECT * FROM dossiers WHERE id IN (${list}) ORDER BY chamber`,
        ...ids,
      ).map((row) => ({
        ...row,
        next_date: null,
        next_stage: null,
        ...corrections.find(({ id, chamber }) => id === row.id && chamber === row.chamber),
      }));
    }
    if (selected.has('timeline'))
      dossier.timeline = db
        .prepare<DbRow>(
          `SELECT * FROM dossier_events WHERE dossier_id IN (${list}) ORDER BY date IS NULL,date,ordinal,event_id`,
        )
        .all(...ids)
        .map((row) => projectTimelineRow(row, timelineDetail));
    if (selected.has('texts'))
      dossier.texts = records(
        db,
        `SELECT id,chamber,dossier_id,public_id,number,date,title,official_url FROM texts WHERE dossier_id IN (${list})
         UNION
         SELECT t.id,t.chamber,t.dossier_id,t.public_id,t.number,t.date,t.title,t.official_url
         FROM dossier_event_texts e JOIN texts t ON t.chamber=e.chamber AND t.id=e.text_id
         WHERE e.dossier_id IN (${list})
         ORDER BY date,id`,
        ...ids,
        ...ids,
      );
    if (selected.has('event_texts'))
      dossier.event_texts = records(
        db,
        `SELECT * FROM dossier_event_texts WHERE dossier_id IN (${list}) ORDER BY event_id,text_id,role`,
        ...ids,
      );
    if (selected.has('votes')) {
      const f = new Filters();
      if (hasTable(db, 'vote_dossiers')) {
        f.add(
          `(chamber,id) IN (SELECT chamber,vote_id FROM vote_dossiers WHERE dossier_id IN (${list}))`,
          ...ids,
        );
      } else {
        f.add(`dossier_id IN (${list})`, ...ids);
      }
      const votes = page(
        db,
        'id,chamber,date,title,outcome,vote_link,official_url',
        'votes',
        f,
        'date DESC,id',
        0,
        25,
      );
      dossier.votes = votes.items;
      dossier.vote_total = votes.total;
      dossier.vote_continuation =
        votes.next_offset === null
          ? null
          : { tool: 'frparl_search_votes', args: { dossier_id: id, offset: votes.next_offset } };
    }
    return { found: true, dossier };
  });
}
