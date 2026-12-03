/**
 * @fileoverview Stage AMELI and resolve amendment texts, authors, fates, and signers.
 * @module services/senat/read-ameli
 */
import type { SourceBatch, SourceInput } from '../parliament/source-contract.js';
import { plainSearchText } from '../parliament/text.js';
import { importCopy } from './copy-import.js';
import { countSkipped, emit, sourceDetail } from './staging.js';

const keys = {
  amd: 'id',
  amdsen: 'amdid, CAST(rng AS INTEGER)',
  txt_ameli: 'id',
  sen_ameli: 'entid',
  sub: 'id',
  ses: 'id',
  sor: 'id',
  irr: 'id',
  grppol_ameli: 'entid',
  ent: 'id',
  gvt: 'entid',
  com_ameli: 'entid',
  typrect: 'id',
  nat: 'id',
  lec_ameli: 'id',
  avicom: 'id',
  avigvt: 'id',
  typsub: 'id',
  mot: 'id',
};

const stage = "CASE t.txttyp WHEN 'S' THEN 'séance' WHEN 'C' THEN 'commission' END";
const publicText =
  "CASE WHEN dep.ann IS NOT NULL AND t.numabs IS NOT NULL THEN 'senat:' || dep.ann || ':' || t.numabs END";
const trimmedNumber = "nullif(trim(a.num), '')";
const number = "coalesce(nullif(trim(a.num), ''), a.numabs)";
const textId = "'ameli:' || t.id";
const amendmentId = "'senat:amd:' || a.id";
const revisionSuffixes = [
  '',
  ' rectifié',
  ' rectifié bis',
  ' rectifié ter',
  ' rectifié quater',
  ' rectifié quinquies',
  ' rectifié sexies',
  ' rectifié septies',
  ' rectifié octies',
  ' rectifié nonies',
  ' rectifié decies',
  ' rectifié undecies',
  ' rectifié duodecies',
  ' rectifié terdecies',
  ' rectifié quaterdecies',
  ' rectifié quindecies',
];

/** Import the complete AMELI snapshot, preserving the filing identifier and revision. */
export async function* readAmeli(
  input: SourceInput,
  created: string[],
): AsyncGenerator<SourceBatch> {
  const { db } = input;
  await importCopy(
    input,
    'var/opt/opendata/ameli.sql',
    'LATIN1',
    new Set(Object.keys(keys)),
    created,
  );
  for (const [table, index] of Object.entries(keys)) {
    input.signal.throwIfAborted();
    db.exec(`CREATE UNIQUE INDEX temp.sn_${table}_key ON sn_${table} (${index})`);
  }
  db.exec(`
    CREATE TEMP TABLE sn_ameli_routes AS
      SELECT dep.ann AS session, t.numabs AS text_number, t.txttyp AS stage, trim(a.num) AS amendment_number
      FROM sn_amd a JOIN sn_txt_ameli t ON t.id = a.txtid JOIN sn_ses dep ON dep.id = t.sesdepid
      WHERE nullif(trim(a.num), '') IS NOT NULL AND t.numabs IS NOT NULL AND dep.ann IS NOT NULL
      GROUP BY dep.ann, t.numabs, t.txttyp, trim(a.num) HAVING COUNT(DISTINCT a.txtid) > 1
  `);
  created.push('sn_ameli_routes');
  db.exec(
    `CREATE INDEX temp.sn_ameli_route_key ON sn_ameli_routes (session, text_number, stage, amendment_number)`,
  );

  for (const [table, label] of [
    ['sor', 'lib'],
    ['irr', 'libirr'],
  ] as const) {
    yield* emit(
      input,
      'reference_values',
      `
      SELECT rowid AS cursor, 'amendment_fates' AS topic, '${table}:' || id AS code,
        ${label} AS label, json_object('source_table', '${table}', 'source_code', id, 'code', cod) AS detail
      FROM sn_${table} WHERE rowid > ? ORDER BY rowid LIMIT 500
    `,
    );
  }
  countSkipped(
    input,
    'ameli_text_unknown_dossier',
    `
    sn_txt_ameli t LEFT JOIN dossiers d ON d.chamber = 'senat' AND d.id = lower(t.doslegsignet)
    WHERE nullif(trim(t.doslegsignet), '') IS NOT NULL AND d.id IS NULL
  `,
  );
  yield* emit(
    input,
    'texts',
    `
    SELECT t.rowid AS cursor, ${textId} AS id, nullif(lower(trim(t.doslegsignet)), '') AS dossier_id,
      ${publicText} AS public_id, t.numabs AS number, substr(t.datdep, 1, 10) AS date,
      coalesce(nullif(t.inl, ''), nullif(t."int", '')) AS title,
      json_patch(${sourceDetail('t', 'id natid lecid sesinsid sesdepid fbuid num int inl urg dis secdel loifin loifinpar txtamd datado numado txtexa pubdellim numabs libdelim libcplnat doslegsignet proacc txttyp ordsnddelib txtetaid fusderid fusder fusderord fusdertyp')},
        json_object('stage', ${stage}, 'deposit_session', dep.ann, 'examination_session', ses.ann,
          'deposit_session_label', dep.lil, 'examination_session_label', ses.lil,
          'reading_label', le.lecpreid, 'reading', le.lib, 'nature', n.lib)) AS detail
    FROM sn_txt_ameli t LEFT JOIN sn_ses dep ON dep.id = t.sesdepid
    LEFT JOIN sn_ses ses ON ses.id = t.sesinsid LEFT JOIN sn_lec_ameli le ON le.id = t.lecid
    LEFT JOIN sn_nat n ON n.id = t.natid WHERE t.rowid > ? ORDER BY t.rowid LIMIT 500
  `,
  );
  countSkipped(
    input,
    'amendment_missing_text',
    `
    sn_amd a LEFT JOIN sn_txt_ameli t ON t.id = a.txtid WHERE t.id IS NULL
  `,
  );
  countSkipped(
    input,
    'amendment_ambiguous_public_url',
    `
    sn_amd a JOIN sn_txt_ameli t ON t.id = a.txtid JOIN sn_ses dep ON dep.id = t.sesdepid
    JOIN sn_ameli_routes r ON r.session = dep.ann AND r.text_number = t.numabs AND r.stage = t.txttyp
    AND r.amendment_number = trim(a.num)
  `,
  );
  yield* amendments(input);
  countSkipped(
    input,
    'orphan_amendment_signer',
    `
    sn_amdsen s LEFT JOIN sn_amd a ON a.id = s.amdid WHERE a.id IS NULL
  `,
  );
  countSkipped(
    input,
    'amendment_signer_without_matricule',
    `
    sn_amdsen s JOIN sn_amd a ON a.id = s.amdid
    LEFT JOIN sn_sen_ameli m ON m.entid = s.senid WHERE nullif(trim(m.mat), '') IS NULL
  `,
  );
  yield* emit(
    input,
    'amendment_signers',
    `
    SELECT s.rowid AS cursor, 'senat:amd:' || s.amdid AS amendment_id, CAST(s.rng AS INTEGER) AS ordinal,
      nullif(upper(trim(m.mat)), '') AS member_id,
      trim(coalesce(nullif(s.prenomuse, ''), m.prenomuse, '') || ' ' ||
        coalesce(nullif(s.nomuse, ''), m.nomuse, '')) AS name,
      CASE WHEN s.rng = '0' THEN 'author' ELSE 'cosigner' END AS role, g.cod AS group_code
    FROM sn_amdsen s JOIN sn_amd a ON a.id = s.amdid
    LEFT JOIN sn_sen_ameli m ON m.entid = s.senid
    LEFT JOIN sn_grppol_ameli g ON g.entid = s.grpid
    WHERE s.rowid > ? ORDER BY s.rowid LIMIT 1000
  `,
  );
  yield* emit(
    input,
    'amendment_relations',
    `
    SELECT a.rowid AS cursor, ${amendmentId} AS amendment_id,
      'sub_amendment_of' AS kind, 'senat:amd:' || p.id AS related_id
    FROM sn_amd a JOIN sn_amd p ON p.id = a.amdperid
    WHERE a.rowid > ? ORDER BY a.rowid LIMIT 500
  `,
  );
}

function* amendments(input: SourceInput): Generator<SourceBatch> {
  const displayNumber = `CASE WHEN a.rev = '0' THEN ${number}
    ELSE ${number} || CASE a.rev ${revisionSuffixes
      .slice(1)
      .map((suffix, index) => `WHEN '${index + 1}' THEN '${suffix}'`)
      .join(' ')} ELSE ' rectifié (' || a.rev || ')' END END`;
  yield* emit(
    input,
    'amendments',
    `
    SELECT a.rowid AS cursor, ${amendmentId} AS id, ${displayNumber} AS number,
      'ameli:' || a.txtid AS text_id, ${publicText} AS public_text_id, nullif(lower(trim(t.doslegsignet)), '') AS dossier_id,
      coalesce(nullif(trim(s.lic), ''), nullif(trim(s.lib), '')) AS article,
      nullif(upper(trim(m.mat)), '') AS author_id,
      coalesce(nullif(trim(coalesce(p.prenomuse, '') || ' ' || coalesce(p.nomuse, '')), ''),
        nullif(trim(coalesce(gv.pre, '') || ' ' || coalesce(gv.nom, '')), ''),
        nullif(ng.libcou, ''), nullif(c.lil, '')) AS author,
      (SELECT count(*) FROM sn_amdsen q WHERE q.amdid = a.id AND q.rng <> '0') AS cosigner_count,
      coalesce(g.cod, ng.cod) AS group_code, substr(a.datdep, 1, 10) AS filing_date,
      ${stage} AS stage,
      CASE
        WHEN a.irrlo1113valid = 'I' OR nullif(a.irrid, '0') IS NOT NULL THEN 'inadmissible'
        WHEN a.sorid IN ('A', 'B', '1', '2') THEN 'adopted'
        WHEN a.sorid IN ('J', 'K', '3') THEN 'rejected'
        WHEN a.sorid IN ('R', '4') THEN 'withdrawn'
        WHEN a.sorid = 'N' THEN 'not_moved'
        WHEN a.sorid = 'S' THEN 'fell'
      END AS fate,
      coalesce(f.lib, i.libirr, a.sorid) AS raw_fate,
      CASE WHEN dep.ann IS NOT NULL AND t.numabs IS NOT NULL AND t.txttyp IN ('S', 'C')
        AND ${trimmedNumber} IS NOT NULL AND rt.session IS NULL
        THEN 'https://www.senat.fr/amendements/' || CASE WHEN t.txttyp = 'C' THEN 'commissions/' ELSE '' END
          || dep.ann || '-' || (CAST(dep.ann AS INTEGER) + 1) || '/' || t.numabs || '/Amdt_' || trim(a.num) || '.html'
        END AS official_url,
      a.dis AS dispositif, a.obj AS expose,
      json_patch(${sourceDetail('a', 'id subid amdperid motid etaid nomentid sorid avcid avgid irrid txtid opmid ocmid ideid discomid num rev typ datdep obs ord autext subpos mot numabs subidder libgrp alinea accgou colleg typrectid motposexa irrlo1113valid irrsaisiepar')},
        json_object('revision', CAST(a.rev AS INTEGER), 'rectification', r.lib, 'subdivision', s.lib,
          'subdivision_type', ty.lib, 'discussion_subdivision', ds.lib,
          'inadmissibility_label', i.libirr, 'inadmissibility_article', i.lilmin, 'inadmissibility_by', i.par,
          'depositor_kind', en.typ, 'government_office', gv.tit, 'commission', c.lil,
          'group_name', coalesce(g.libcou, ng.libcou),
          'motion_label', mo.lib, 'advice_commission', ac.lib, 'advice_government', ag.lib,
          'filing_session', dep.ann, 'examination_session', ses.ann, 'reading_id', t.lecid)) AS detail
    FROM sn_amd a LEFT JOIN sn_txt_ameli t ON t.id = a.txtid
    LEFT JOIN sn_ses dep ON dep.id = t.sesdepid LEFT JOIN sn_ses ses ON ses.id = t.sesinsid
    LEFT JOIN sn_sub s ON s.id = a.subid LEFT JOIN sn_sub ds ON ds.id = a.subidder
    LEFT JOIN sn_typsub ty ON ty.id = s.typid
    LEFT JOIN sn_sor f ON f.id = a.sorid LEFT JOIN sn_irr i ON i.id = a.irrid
    LEFT JOIN sn_typrect r ON r.id = a.typrectid LEFT JOIN sn_mot mo ON mo.id = a.motid
    LEFT JOIN sn_avicom ac ON ac.id = a.avcid LEFT JOIN sn_avigvt ag ON ag.id = a.avgid
    LEFT JOIN sn_amdsen p ON p.rowid = (SELECT q.rowid FROM sn_amdsen q WHERE q.amdid = a.id
      ORDER BY CAST(q.rng AS INTEGER), q.rowid LIMIT 1)
    LEFT JOIN sn_sen_ameli m ON m.entid = p.senid LEFT JOIN sn_grppol_ameli g ON g.entid = p.grpid
    LEFT JOIN sn_grppol_ameli ng ON ng.entid = a.nomentid LEFT JOIN sn_gvt gv ON gv.entid = a.nomentid
    LEFT JOIN sn_com_ameli c ON c.entid = a.nomentid LEFT JOIN sn_ent en ON en.id = a.nomentid
    LEFT JOIN sn_ameli_routes rt ON rt.session = dep.ann AND rt.text_number = t.numabs
      AND rt.stage = t.txttyp AND rt.amendment_number = trim(a.num)
    WHERE a.rowid > ? ORDER BY a.rowid LIMIT 128
  `,
    (row) => {
      row.search_text = [row.dispositif, row.expose]
        .map((html) => (typeof html === 'string' ? plainSearchText(html) : ''))
        .join(' ');
    },
  );
}
