/**
 * @fileoverview Search merged dossiers and reconstruct the texts, readings and votes of both chambers.
 * @module services/parliament/dossier-queries
 */
import { isCanonicalProcedure } from '../assemblee/normalize-assemblee-dossier.js';
import { dossierId, invalid, linkedIds } from './identifiers.js';
import { type Data, Filters, page, readFamily, records, whereIn } from './queries.js';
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

const listing = `(SELECT d.id,d.chamber,d.title,d.origin,d.procedure,d.official_url,
  CASE WHEN d.chamber='assemblee' THEN d.id END assemblee_id,CASE WHEN d.chamber='senat' THEN d.id ELSE s.id END senat_id,
  coalesce(b.link_source,'none') link_source,
  coalesce(CASE WHEN d.state='promulgated' THEN d.promulgation_date END,CASE WHEN s.state='promulgated' THEN s.promulgation_date END) promulgation_date,
  coalesce(d.jo_number,s.jo_number) jo_number,
  CASE WHEN d.state='promulgated' OR s.state='promulgated' THEN 'promulgated' WHEN s.state='adopted' THEN 'adopted' ELSE coalesce(d.state,s.state) END state,
  CASE WHEN coalesce(s.last_date,'')>coalesce(d.last_date,'') THEN s.last_date ELSE d.last_date END last_date,
  CASE WHEN coalesce(s.last_date,'')>coalesce(d.last_date,'') THEN s.last_stage ELSE d.last_stage END last_stage,
  CASE WHEN d.chamber='assemblee' THEN trim(CAST(coalesce(
    json_extract(d.detail,'$.procedureParlementaire.code."#text"'),
    json_extract(d.detail,'$.procedureParlementaire.code')
  ) AS TEXT)) END assemblee_procedure_code,
  CASE WHEN d.chamber='senat' THEN json_extract(d.detail,'$.typloicod')
    ELSE json_extract(s.detail,'$.typloicod') END senat_procedure_code,
  d.rowid first_row,s.rowid second_row FROM dossiers d LEFT JOIN dossier_bridge b ON b.an_id=d.id LEFT JOIN dossiers s ON s.chamber='senat' AND s.id=b.sn_id
  WHERE d.chamber='assemblee' OR NOT EXISTS(SELECT 1 FROM dossier_bridge paired WHERE paired.sn_id=d.id)) merged`;

export function searchDossiers(input: DossierSearch) {
  return readFamily('dossiers', undefined, (db) => {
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
            'Call frparl_list_reference with topic procedures for source codes, or use a procedure value returned by frparl_search_dossiers.',
          );
        }
        f.eq('procedure', procedure);
      }
    }
    f.eq('state', input.state);
    f.dates('last_date', input.from_date, input.to_date);
    return page(
      db,
      'id,chamber,assemblee_id,senat_id,title,origin,procedure,state,last_stage,last_date,promulgation_date,jo_number,link_source,official_url',
      listing,
      f,
      'last_date DESC,id',
      input.offset,
      input.limit,
    );
  });
}

export function getDossier(value: string) {
  return readFamily('dossiers', undefined, (db) => {
    const id = dossierId(db, value);
    const ids = linkedIds(db, 'dossier', id);
    const list = whereIn(ids);
    const dossiers = records(
      db,
      `SELECT * FROM dossiers WHERE id IN (${list}) ORDER BY chamber`,
      ...ids,
    );
    if (!dossiers.length) return { found: false, dossier: null };
    const f = new Filters();
    f.add(`dossier_id IN (${list})`, ...ids);
    const votes = page(
      db,
      'id,chamber,date,title,outcome,vote_link,official_url',
      'votes',
      f,
      'date DESC,id',
      0,
      25,
    );
    const bridge = db
      .prepare<{ link_source: string }>(
        'SELECT link_source FROM dossier_bridge WHERE an_id=? OR sn_id=?',
      )
      .get(id, id);
    const dossier: Data = {
      id,
      link_source: bridge?.link_source ?? 'none',
      dossiers,
      timeline: records(
        db,
        `SELECT * FROM dossier_events WHERE dossier_id IN (${list}) ORDER BY date IS NULL,date,ordinal,event_id`,
        ...ids,
      ),
      texts: records(
        db,
        `SELECT id,chamber,dossier_id,public_id,number,date,title,official_url FROM texts WHERE dossier_id IN (${list}) ORDER BY date,id`,
        ...ids,
      ),
      event_texts: records(
        db,
        `SELECT * FROM dossier_event_texts WHERE dossier_id IN (${list}) ORDER BY event_id,text_id,role`,
        ...ids,
      ),
      votes: votes.items,
      vote_total: votes.total,
      vote_continuation:
        votes.next_offset === null
          ? null
          : { tool: 'frparl_search_votes', args: { dossier_id: id, offset: votes.next_offset } },
    };
    return { found: true, dossier };
  });
}
