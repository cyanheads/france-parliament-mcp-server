/**
 * @fileoverview Normalize DOSLEG roll calls and preserve sitting links, corrections, and delegations.
 * @module services/senat/dosleg-votes
 */
import type { SourceBatch, SourceInput } from '../parliament/source-contract.js';
import { countSkipped, emit, sourceDetail } from './staging.js';

function voteKey(alias: string) {
  return `'scr' || ${alias}.sesann || '-' || ${alias}.scrnum`;
}

const sitting = `LEFT JOIN sn_date_seance s ON s.code = v.code
  LEFT JOIN sn_lecass a ON a.lecassidt = s.lecidt
  LEFT JOIN sn_lecture r ON r.lecidt = a.lecidt
  LEFT JOIN sn_loi l ON l.loicod = r.loicod AND nullif(l.signet, '') IS NOT NULL`;
const forCount = 'CAST(coalesce(v.scrpou, v.scrpousea) AS INTEGER)';
const againstCount = 'CAST(coalesce(v.scrcon, v.scrconsea) AS INTEGER)';
const expressed = 'CAST(coalesce(v.scrsuf, v.scrsufsea) AS INTEGER)';
const votesCast = 'CAST(coalesce(v.scrvot, v.scrvotsea) AS INTEGER)';
const majority = "CAST(coalesce(nullif(v.scrmaj, '0'), nullif(v.scrmajsea, '0')) AS INTEGER)";

function outcome(pour: string, contre: string, threshold: string) {
  return `CASE WHEN ${pour} IS NOT NULL AND ${contre} IS NOT NULL THEN
    CASE WHEN CASE WHEN ${threshold} IS NOT NULL THEN ${pour} >= ${threshold}
      ELSE ${pour} > ${contre} END THEN 'adopted' ELSE 'rejected' END END`;
}

/** Emit official results separately from each individual position and post-sitting correction. */
export function* doslegVotes(input: SourceInput): Generator<SourceBatch> {
  countSkipped(input, 'vote_without_dossier', `sn_scr v ${sitting} WHERE l.loicod IS NULL`);
  yield* emit(
    input,
    'votes',
    `
    SELECT v.rowid AS cursor, ${voteKey('v')} AS id, v.scrnum AS number,
      substr(coalesce(v.scrdateff, v.scrdat), 1, 10) AS date, v.scrint AS title,
      ${outcome(forCount, againstCount, majority)} AS outcome,
      lower(l.signet) AS dossier_id, CASE WHEN l.loicod IS NOT NULL THEN 'date_seance' END AS vote_link,
      'https://www.senat.fr/scrutin-public/' || v.sesann || '/' || ${voteKey('v')} || '.html' AS official_url,
      json_patch(${sourceDetail('v', 'sesann code scrdat scrdateff scrpou scrcon scrsuf scrvot scrmaj scrpousea scrconsea scrsufsea scrvotsea scrmajsea scrjso')},
        json_object('tallies', json_object(
            'pour', ${forCount}, 'contre', ${againstCount}, 'votants', ${votesCast}, 'exprimes', ${expressed},
            'majorite_requise', ${majority}, 'non_votants', NULL,
            'abstentions', CASE WHEN ${votesCast} >= ${expressed} THEN ${votesCast} - ${expressed} END),
          'abstentions_provenance', CASE WHEN ${votesCast} >= ${expressed} THEN 'votants_minus_exprimes' END,
          'sitting_tallies', json_object('pour', CAST(v.scrpousea AS INTEGER), 'contre', CAST(v.scrconsea AS INTEGER),
            'votants', CAST(v.scrvotsea AS INTEGER), 'exprimes', CAST(v.scrsufsea AS INTEGER),
            'majorite_requise', CAST(nullif(v.scrmajsea, '0') AS INTEGER)),
          'sitting_outcome', ${outcome('CAST(v.scrpousea AS INTEGER)', 'CAST(v.scrconsea AS INTEGER)', "CAST(nullif(v.scrmajsea, '0') AS INTEGER)")},
          'outcome_provenance', 'published_tallies',
          'requester', v.soslib, 'footnote', v.scrbaspag, 'sitting_date', substr(s.date_s, 1, 10),
          'reading_id', r.lecidt, 'assembly_reading_id', a.lecassidt,
          'amendable_text', CASE WHEN a.codass = 'S' AND a.lecassameses IS NOT NULL AND a.lecassame IS NOT NULL
            THEN 'senat:' || a.lecassameses || ':' || a.lecassame END)) AS detail
    FROM sn_scr v ${sitting} WHERE v.rowid > ? ORDER BY v.rowid LIMIT 500
  `,
  );
  yield* emit(
    input,
    'vote_dossiers',
    `
    SELECT v.rowid AS cursor, ${voteKey('v')} AS vote_id,
      lower(l.signet) AS dossier_id, 'date_seance' AS vote_link
    FROM sn_scr v ${sitting}
    WHERE v.rowid > ? AND l.loicod IS NOT NULL ORDER BY v.rowid LIMIT 500
  `,
  );

  countSkipped(
    input,
    'orphan_vote_position',
    `
    sn_votsen p LEFT JOIN sn_scr v USING (sesann, scrnum) WHERE v.scrnum IS NULL
  `,
  );
  countSkipped(
    input,
    'vote_position_unknown_member',
    `
    sn_votsen p JOIN sn_scr v USING (sesann, scrnum) LEFT JOIN members m ON m.chamber = 'senat' AND m.id = p.senmat
    WHERE m.id IS NULL
  `,
  );
  yield* emit(
    input,
    'vote_positions',
    `
    SELECT p.rowid AS cursor, ${voteKey('p')} AS vote_id, upper(p.senmat) AS member_id,
      CASE p.posvotcod WHEN '1' THEN 'pour' WHEN '2' THEN 'contre' WHEN '3' THEN 'abstention' WHEN '4' THEN 'non_votant' END AS position,
      CASE WHEN nullif(trim(p.senmatdel), '') IS NOT NULL THEN 1 ELSE 0 END AS delegation,
      s.stavotlib AS status,
      json_object('position_code', p.posvotcod, 'position_label', q.posvotlib, 'status_code', p.stavotidt,
        'delegator_id', nullif(trim(p.senmatdel), ''), 'title_code', p.titsencod, 'marker', p.votsenmar) AS detail
    FROM sn_votsen p JOIN sn_scr v USING (sesann, scrnum)
    LEFT JOIN sn_posvot q ON q.posvotcod = p.posvotcod
    LEFT JOIN sn_stavot s ON s.stavotidt = p.stavotidt
    WHERE p.rowid > ? ORDER BY p.rowid LIMIT 1000
  `,
  );
  countSkipped(
    input,
    'orphan_vote_correction',
    `
    sn_corscr c LEFT JOIN sn_scr v USING (sesann, scrnum) WHERE v.scrnum IS NULL
  `,
  );
  countSkipped(
    input,
    'empty_vote_correction',
    `
    sn_corscr c JOIN sn_scr v USING (sesann, scrnum)
    WHERE nullif(trim(c.corscrtxt), '') IS NULL AND nullif(trim(c.corscrurl), '') IS NULL
  `,
  );
  yield* emit(
    input,
    'vote_corrections',
    `
    SELECT c.rowid AS cursor, ${voteKey('c')} AS vote_id, CAST(c.corscrord AS INTEGER) AS ordinal,
      json_object('text', c.corscrtxt, 'official_url', c.corscrurl) AS detail
    FROM sn_corscr c JOIN sn_scr v USING (sesann, scrnum)
    WHERE c.rowid > ? AND (nullif(trim(c.corscrtxt), '') IS NOT NULL OR nullif(trim(c.corscrurl), '') IS NOT NULL)
    ORDER BY c.rowid LIMIT 500
  `,
  );
  countSkipped(
    input,
    'orphan_vote_amendment_number',
    `
    sn_amescr a LEFT JOIN sn_scr v USING (sesann, scrnum) WHERE v.scrnum IS NULL
  `,
  );
  const firstNumber = `a.rowid = (SELECT min(n.rowid) FROM sn_amescr n
    WHERE n.sesann = a.sesann AND n.scrnum = a.scrnum AND n.amescrnum = a.amescrnum)`;
  countSkipped(
    input,
    'duplicate_vote_amendment_number',
    `
    sn_amescr a JOIN sn_scr v USING (sesann, scrnum) WHERE NOT (${firstNumber})
  `,
  );
  yield* emit(
    input,
    'vote_amendments',
    `
    SELECT a.rowid AS cursor, ${voteKey('a')} AS vote_id, trim(a.amescrnum) AS number
    FROM sn_amescr a JOIN sn_scr v USING (sesann, scrnum)
    WHERE a.rowid > ? AND ${firstNumber} ORDER BY a.rowid LIMIT 500
  `,
  );
}
