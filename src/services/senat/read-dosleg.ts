/**
 * @fileoverview Stage DOSLEG and normalize legislative dossiers, texts, timeline, and votes.
 * @module services/senat/read-dosleg
 */
import type { SourceBatch, SourceInput } from '../parliament/source-contract.js';
import { importCopy } from './copy-import.js';
import { doslegVotes } from './dosleg-votes.js';
import { countSkipped, emit, sourceDetail } from './staging.js';

const keys = {
  loi: 'loicod',
  lecture: 'lecidt',
  lecass: 'lecassidt',
  texte: 'texcod',
  texte_ancien: 'id',
  doc: 'docidt',
  auteur: 'autcod',
  ecr: 'typedoc, texcod, ecrnumtri',
  rap: 'rapcod',
  lecassrap: 'lecassidt, rapcod',
  date_seance: 'code',
  evtsea: 'evtseacle',
  docsea: 'evtseacle, docseaord',
  typevtsea: 'typevtcod',
  etaloi: 'etaloicod',
  typloi: 'typloicod',
  typlec: 'typleccod',
  typdoc: 'typdoccod',
  oritxt: 'oritxtcod',
  org: 'orgcod',
  typorg: 'typorgcod',
  ass: 'codass',
  orippr: 'oripprcod',
  rolsig: 'signataire',
  scr: 'sesann, scrnum',
  votsen: 'sesann, scrnum, senmat',
  corscr: 'sesann, scrnum, corscrord',
  posvot: 'posvotcod',
  stavot: 'stavotidt',
  amescr: 'sesann, scrnum, amescrnum',
};

function url(field: string, relativeDirectory = '/') {
  const trimmedDir = relativeDirectory.replace(/^\/+/, '');
  const prefixed = trimmedDir
    ? `\n    WHEN ${field} LIKE '${trimmedDir}%' THEN 'https://www.senat.fr/' || ${field}`
    : '';
  return `CASE
    WHEN ${field} LIKE 'https://%' OR ${field} LIKE 'http://%' THEN ${field}
    WHEN ${field} LIKE '//%' THEN 'https:' || ${field}
    WHEN ${field} LIKE '/%' THEN 'https://www.senat.fr' || ${field}${prefixed}
    WHEN NULLIF(trim(${field}), '') IS NOT NULL THEN 'https://www.senat.fr${relativeDirectory}' || ${field}
  END`;
}

const primaryTitle =
  "coalesce(nullif(trim(l.loiint), ''), nullif(trim(l.loitit), ''), nullif(trim(l.loient), ''))";
const dossierKey = 'lower(l.signet)';
// DOSLEG uses date_loi for the adoption of a resolution and loidatjo for publication.
const resolution = "t.groupe = 'ppr'";

/** Import a DOSLEG snapshot and retain the published sitting and reading provenance. */
export async function* readDosleg(
  input: SourceInput,
  created: string[],
): AsyncGenerator<SourceBatch> {
  const { db } = input;
  await importCopy(input, 'dosleg.sql', 'UTF8', new Set(Object.keys(keys)), created);
  for (const [table, index] of Object.entries(keys)) {
    input.signal.throwIfAborted();
    const unique = table === 'ecr' || table === 'amescr' ? '' : 'UNIQUE ';
    db.exec(`CREATE ${unique}INDEX temp.sn_${table}_key ON sn_${table} (${index})`);
  }
  db.exec(`
    CREATE INDEX temp.sn_text_reading ON sn_texte (lecassidt);
    CREATE INDEX temp.sn_dossier_reading ON sn_lecture (loicod);
    CREATE INDEX temp.sn_assembly_reading ON sn_lecass (lecidt);
    CREATE INDEX temp.sn_reading_sittings ON sn_date_seance (lecidt);
    CREATE INDEX temp.sn_ecr_report ON sn_ecr (typedoc, rapcod, ecrnumtri);
    CREATE INDEX temp.sn_ecr_doc ON sn_ecr (typedoc, docidt, ecrnumtri);
  `);
  yield* referenceAndOrgans(input);
  stageTimeline(input, created);
  countSkipped(input, 'dossier_missing_signet', "sn_loi WHERE nullif(signet, '') IS NULL");
  yield* emit(
    input,
    'dossiers',
    `
    SELECT l.rowid AS cursor, ${dossierKey} AS id, ${dossierKey} AS slug, ${dossierKey} AS senate_hint,
      ${primaryTitle} AS title, nullif(trim(l.url_an), '') AS assembly_hint,
      CASE
        WHEN t.groupe = 'pjl' OR l.typloicod = 'cvn' THEN 'gouvernement'
        WHEN first_origin.oritxtcod = '4' THEN 'assemblee'
        WHEN first_origin.oritxtcod = '1' THEN 'senat'
      END AS origin,
      CASE
        WHEN l.typloicod IN ('pplc', 'pjlc') THEN 'constitutionnelle'
        WHEN l.typloicod IN ('pplo', 'pjlo') THEN 'organique'
        WHEN l.typloicod = 'pjlf' THEN 'loi_de_finances'
        WHEN l.typloicod = 'pjlr' THEN 'loi_de_finances_rectificative'
        WHEN l.typloicod = 'pjfs' THEN 'loi_de_financement_de_la_securite_sociale'
        WHEN l.typloicod = 'cvn' THEN 'ratification'
        WHEN l.typloicod = 'enq' THEN 'commission_enquete'
        WHEN t.groupe = 'ppr' THEN 'proposition_de_resolution'
        WHEN t.groupe = 'ppl' THEN 'proposition_de_loi'
        WHEN t.groupe = 'pjl' THEN 'projet_de_loi'
        ELSE l.typloicod
      END AS procedure,
      CASE
        WHEN l.date_loi IS NOT NULL AND NOT (${resolution}) THEN 'promulgated'
        WHEN l.etaloicod = '04' THEN 'adopted'
        WHEN l.etaloicod = '01' THEN 'in_progress'
        WHEN l.etaloicod = '02' THEN 'merged'
        WHEN l.etaloicod = '03' THEN 'rejected'
        WHEN l.etaloicod = '05' THEN 'lapsed'
        WHEN l.etaloicod = '06' THEN 'withdrawn'
      END AS state,
      CASE WHEN NOT (${resolution}) THEN substr(l.date_loi, 1, 10) END AS promulgation_date,
      l.loinumjo AS jo_number,
      (SELECT e.date FROM sn_timeline e WHERE e.dossier_id = lower(l.signet) AND e.date IS NOT NULL
        ORDER BY e.date DESC, e.ordinal DESC, e.event_id DESC LIMIT 1) AS last_date,
      (SELECT e.label FROM sn_timeline e WHERE e.dossier_id = lower(l.signet) AND e.date IS NOT NULL
        ORDER BY e.date DESC, e.ordinal DESC, e.event_id DESC LIMIT 1) AS last_stage,
      'https://www.senat.fr/dossier-legislatif/' || l.signet || '.html' AS official_url,
      json_patch(${sourceDetail('l', 'loicod typloicod etaloicod signet loient loitit loiintori loititjo numero urgence url_jo loinumjo loidatjo date_loi url_jo2 loinumjo2 loidatjo2 url_jo3 loinumjo3 loidatjo3 deccoccod deccocurl num_decision date_decision doscocurl loicodmai loinoudelibcod motionloiorigcod objet url_ordonnance saisine_date saisine_par url_an url_presart signetalt orgcod proaccdat proaccoppdat retproaccdat en_clair_url en_clair_image en_clair_chapo')},
        json_object('procedure_label', t.typloilib, 'state_label', s.etaloilib,
          'jo_url', l.url_jo, 'jo_date', substr(l.loidatjo, 1, 10),
          'decision_url', l.deccocurl, 'decision_number', l.num_decision, 'decision_date', substr(l.date_decision, 1, 10))) AS detail
    FROM sn_loi l
    LEFT JOIN sn_typloi t ON t.typloicod = l.typloicod
    LEFT JOIN sn_etaloi s ON s.etaloicod = l.etaloicod
    LEFT JOIN sn_texte first_origin ON first_origin.rowid = (
      SELECT x.rowid FROM sn_lecture r JOIN sn_lecass a ON a.lecidt = r.lecidt
      JOIN sn_texte x ON x.lecassidt = a.lecassidt
      WHERE r.loicod = l.loicod AND x.oritxtcod IN ('1', '4') AND x.txtoritxtdat IS NOT NULL
      ORDER BY x.txtoritxtdat, a.ordreass, x.texcod LIMIT 1
    )
    WHERE l.rowid > ? AND nullif(l.signet, '') IS NOT NULL ORDER BY l.rowid LIMIT 500
  `,
  );
  yield* doslegTexts(input);
  yield* emit(
    input,
    'dossier_events',
    `
    SELECT rowid AS cursor, dossier_id, event_id, parent_id, ordinal, code, date, label, organ_id, detail
    FROM sn_timeline WHERE rowid > ? ORDER BY rowid LIMIT 500
  `,
  );
  yield* emit(
    input,
    'dossier_event_texts',
    `
    SELECT rowid AS cursor, dossier_id, event_id, text_id, role
    FROM sn_timeline WHERE rowid > ? AND text_id IS NOT NULL ORDER BY rowid LIMIT 500
  `,
  );
  yield* doslegVotes(input);
}

function* referenceAndOrgans(input: SourceInput): Generator<SourceBatch> {
  yield* emit(
    input,
    'organs',
    `
    SELECT rowid AS cursor, 'dosleg:' || orgcod AS id,
      coalesce(nullif(orgliblon, ''), nullif(orglibcou, ''), orgnom) AS label,
      CASE WHEN typorgcod = 'DELEG' THEN 'delegation' ELSE 'committee' END AS kind,
      substr(orgdatdeb, 1, 10) AS start_date, substr(orgdatfin, 1, 10) AS end_date,
      ${sourceDetail('o', 'orgcod typorgcod orgnom orglibcou orglibaff codass orgurl senorgcod')} AS detail
    FROM sn_org o WHERE rowid > ? ORDER BY rowid LIMIT 500
  `,
  );
  for (const [table, code, label, topic] of [
    ['typloi', 'typloicod', 'typloilib', 'procedures'],
    ['typlec', 'typleccod', 'typleclib', 'act_codes'],
    ['typdoc', 'typdoccod', 'typdoclib', 'act_codes'],
    ['typevtsea', 'typevtcod', 'typevtlib', 'act_codes'],
    ['oritxt', 'oritxtcod', 'oritxtlib', 'act_codes'],
    ['typorg', 'typorgcod', 'typorglib', 'organ_types'],
    ['posvot', 'posvotcod', 'posvotlib', 'vote_codes'],
    ['stavot', 'stavotidt', 'stavotlib', 'vote_codes'],
  ] as const) {
    yield* emit(
      input,
      'reference_values',
      `
      SELECT rowid AS cursor, '${topic}' AS topic, '${table}:' || ${code} AS code,
        ${label} AS label, json_object('source_code', ${code}, 'source_table', '${table}') AS detail
      FROM sn_${table} WHERE rowid > ? ORDER BY rowid LIMIT 500
    `,
    );
  }
}

function authors(kind: 'T' | 'R' | 'D', id: string) {
  const field = kind === 'T' ? 'x.texcod' : kind === 'R' ? 'x.rapcod' : 'x.docidt';
  return `json((SELECT json_group_array(json_object('author_id', a.autcod,
    'member_id', nullif(a.autmat, ''), 'name', trim(coalesce(a.prenom || ' ', '') || coalesce(a.nomuse, '')),
    'role', r.rolsiglib, 'rank', x.ecrnumtri, 'capacity', x.ecrqua))
    FROM sn_ecr x JOIN sn_auteur a ON a.autcod = x.autcod
    LEFT JOIN sn_rolsig r ON r.signataire = x.signataire
    WHERE x.typedoc = '${kind}' AND ${field} = ${id} ORDER BY x.ecrnumtri))`;
}

function stageTimeline(input: SourceInput, created: string[]) {
  input.db.exec(`
    CREATE TEMP TABLE sn_timeline (
      dossier_id TEXT, event_id TEXT, parent_id TEXT, ordinal INTEGER, code TEXT, date TEXT,
      label TEXT, organ_id TEXT, detail TEXT, text_id TEXT, role TEXT
    )
  `);
  created.push('sn_timeline');
  input.db.exec(`
    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'lecture:' || r.lecidt, NULL, CAST(coalesce(t.typlecord, '0') AS INTEGER),
      'typlec:' || r.typleccod, NULL, coalesce(nullif(trim(r.leccom), ''), t.typleclib), NULL,
      ${sourceDetail('r', 'lecidt loicod typleccod leccom')}, NULL, NULL
    FROM sn_lecture r JOIN sn_loi l ON l.loicod = r.loicod
    LEFT JOIN sn_typlec t ON t.typleccod = r.typleccod
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'lecass:' || a.lecassidt, 'lecture:' || r.lecidt, CAST(a.ordreass AS INTEGER),
      'ass:' || a.codass, NULL, c.libass, 'dosleg:' || a.orgcod,
      json_patch(${sourceDetail('a', 'lecassidt lecidt codass sesann ptlnum ptlurl ptlnumcpl ptlnot ptlurl2 ptlnot2 ptlurl3 ptlnot3 ptlnumcpl2 ptlnumcpl3 lecassame lecassameses orgcod loiintmod reucom debatsurl depot_only lecassamedat lecassamecomdat orippr libppr sesppr ptlurlcom aliasppr lecassamecom lecassamesescom ptlnumcom lecassameado lecassameadodat lecassameadoses lecassamecomado lecassamecomadodat lecassamecomadoses')},
        json_object('debates_url', ${url('a.debatsurl')}, 'proposal_origin', p.oripprlib)), NULL, NULL
    FROM sn_lecass a JOIN sn_lecture r ON r.lecidt = a.lecidt
    JOIN sn_loi l ON l.loicod = r.loicod
    LEFT JOIN sn_ass c ON c.codass = a.codass
    LEFT JOIN sn_orippr p ON p.oripprcod = a.orippr
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'texte:' || t.texcod, 'lecass:' || a.lecassidt,
      CAST(o.oriordre AS INTEGER), 'oritxt:' || t.oritxtcod,
      substr(coalesce(t.txtoritxtdat, t.texdatsea), 1, 10), coalesce(o.oritxtlib, 'Texte'),
      'dosleg:' || coalesce(t.orgcod, a.orgcod),
      json_patch(${sourceDetail('t', 'texnum sesann numerobis txtoritxtdat texdatsea oritxtcod typtxtcod typurl url2 url3 url4 url2txt url3txt url4txt reserve_comspe datrejet_disc_immediate texace url_cnen')},
        json_object('official_url', ${url('t.texurl', '/leg/')}, 'authors', ${authors('T', 't.texcod')})),
      'dosleg:texte:' || t.texcod, 'text'
    FROM sn_texte t JOIN sn_lecass a ON a.lecassidt = t.lecassidt
    JOIN sn_lecture r ON r.lecidt = a.lecidt JOIN sn_loi l ON l.loicod = r.loicod
    LEFT JOIN sn_oritxt o ON o.oritxtcod = t.oritxtcod
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'rap:' || a.lecassidt || ':' || p.rapcod, 'lecass:' || a.lecassidt,
      CAST(p.lecassrapord AS INTEGER), q.coddenrap, substr(coalesce(q.date_depot, q.rapdatsea), 1, 10),
      coalesce(nullif(q.raptil, ''), nullif(q.raptitcou, ''), 'Rapport'), 'dosleg:' || a.orgcod,
      json_patch(${sourceDetail('q', 'rapcod sesann coddenrap rapnum raptom rapfac rapann rapvol raptitcou raptil url2 url3 url4 url2txt url3txt url4txt date_depot rapnuman numerobis rapsoustit rapdatsea depot_only')},
        json_object('official_url', ${url('q.rapurl', '/rap/')}, 'rapporteurs', ${authors('R', 'q.rapcod')})),
      'dosleg:rap:' || q.rapcod, 'report'
    FROM sn_lecassrap p JOIN sn_rap q ON q.rapcod = p.rapcod
    JOIN sn_lecass a ON a.lecassidt = p.lecassidt JOIN sn_lecture r ON r.lecidt = a.lecidt
    JOIN sn_loi l ON l.loicod = r.loicod WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'doc:' || d.docidt, 'lecture:' || r.lecidt, CAST(d.docnum AS INTEGER),
      'typdoc:' || d.typdoccod, substr(coalesce(d.docdat, d.date_depot, d.docdatsea), 1, 10),
      coalesce(nullif(d.docint, ''), nullif(d.doctitcou, ''), p.typdoclib), NULL,
      json_patch(${sourceDetail('d', 'docnum sesann docdat date_depot docdatsea typdoccod')},
        json_object('official_url', ${url('d.docurl')}, 'authors', ${authors('D', 'd.docidt')})),
      'dosleg:doc:' || d.docidt, 'document'
    FROM sn_doc d JOIN sn_lecture r ON r.lecidt = d.lecidt
    JOIN sn_loi l ON l.loicod = r.loicod LEFT JOIN sn_typdoc p ON p.typdoccod = d.typdoccod
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'seance:' || s.code, 'lecass:' || a.lecassidt, CAST(s.code AS INTEGER),
      'date_seance', substr(s.date_s, 1, 10), 'Séance publique', 'dosleg:' || a.orgcod,
      json_object('sitting_code', s.code, 'status', s.statut, 'debates_url', ${url('a.debatsurl')}), NULL, NULL
    FROM sn_date_seance s JOIN sn_lecass a ON a.lecassidt = s.lecidt
    JOIN sn_lecture r ON r.lecidt = a.lecidt JOIN sn_loi l ON l.loicod = r.loicod
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT lower(l.signet), 'evtsea:' || e.evtseacle, 'lecass:' || a.lecassidt, CAST(e.evtseacle AS INTEGER),
      'typevtsea:' || e.typevtcod, substr(e.evtseadat, 1, 10), k.typevtlib, 'dosleg:' || a.orgcod,
      json_object('documents', json((SELECT json_group_array(json_object(
        'url', ${url('d.docseaurl')}, 'label', d.docseaurltxt, 'prefix', d.docseaurlava, 'suffix', d.docseaurlapr))
        FROM (SELECT * FROM sn_docsea WHERE evtseacle = e.evtseacle ORDER BY CAST(docseaord AS INTEGER)) d))), NULL, NULL
    FROM sn_evtsea e JOIN sn_loi l ON l.loicod = e.loicod
    LEFT JOIN sn_lecass a ON a.lecassidt = e.lecassidt LEFT JOIN sn_typevtsea k ON k.typevtcod = e.typevtcod
    WHERE nullif(l.signet, '') IS NOT NULL;

    INSERT INTO sn_timeline
    SELECT ${dossierKey},
      CASE WHEN ${resolution} THEN 'loi:adoption' ELSE 'loi:promulgation' END,
      NULL, 0, CASE WHEN ${resolution} THEN 'adoption' ELSE 'promulgation' END, substr(l.date_loi, 1, 10),
      CASE WHEN ${resolution} THEN 'Adoption' ELSE 'Promulgation' END,
      NULL,
      CASE WHEN ${resolution} THEN json_object('jo_date', substr(l.loidatjo, 1, 10), 'url', l.url_jo)
        ELSE json_object('law_number', l.numero, 'url', l.url_jo) END,
      NULL, NULL
    FROM sn_loi l JOIN sn_typloi t ON t.typloicod = l.typloicod
    WHERE l.date_loi IS NOT NULL AND nullif(l.signet, '') IS NOT NULL
      AND (NOT (${resolution}) OR l.etaloicod = '04');

    INSERT INTO sn_timeline
    SELECT lower(signet), 'loi:decision', NULL, 0, 'conseil_constitutionnel', substr(date_decision, 1, 10),
      'Décision du Conseil constitutionnel', NULL,
      json_object('decision_number', num_decision, 'url', deccocurl), NULL, NULL
    FROM sn_loi WHERE date_decision IS NOT NULL AND nullif(signet, '') IS NOT NULL;

    CREATE INDEX temp.sn_timeline_dates ON sn_timeline (dossier_id, date, ordinal, event_id);
  `);
}

function* doslegTexts(input: SourceInput): Generator<SourceBatch> {
  const textUrl = url('t.texurl', '/leg/');
  yield* emit(
    input,
    'texts',
    `
    SELECT t.rowid AS cursor, 'dosleg:texte:' || t.texcod AS id, nullif(lower(l.signet), '') AS dossier_id,
      CASE
        WHEN a.codass = 'S'
          AND NULLIF(t.texnum, '') IS NOT NULL
          AND t.texnum NOT GLOB '*[^0-9]*'
          AND CAST(t.texnum AS INTEGER) > 0
          AND NULLIF(t.sesann, '') IS NOT NULL
          AND NOT (coalesce(t.typurl, '') = 'E' AND lower(coalesce(t.texurl, '')) NOT LIKE '%senat.fr%')
        THEN CASE
          WHEN (
            (${textUrl}) LIKE 'https://www.senat.fr/leg/%'
            AND (
              lower(trim(substr(${textUrl}, 26))) LIKE 'tas%'
              OR lower(trim(substr(${textUrl}, 26))) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]/ta*'
            )
          ) OR (
            nullif(trim(t.texurl), '') IS NULL
            AND t.oritxtcod IN ('2','6','7','8','9','11','27','31','34','40','42','43')
          )
          THEN 'senat:tas:' || t.sesann || ':' || t.texnum
          ELSE 'senat:' || t.sesann || ':' || t.texnum
        END
      END AS public_id,
      nullif(t.texnum, '') AS number, substr(coalesce(t.txtoritxtdat, t.texdatsea), 1, 10) AS date,
      coalesce(${primaryTitle}, o.oritxtlib) AS title, ${textUrl} AS official_url,
      ${sourceDetail('t', 'texcod oritxtcod typtxtcod typurl lecassidt sesann orgcod url2 url3 url4 url2txt url3txt url4txt numerobis')} AS detail
    FROM sn_texte t LEFT JOIN sn_lecass a ON a.lecassidt = t.lecassidt
    LEFT JOIN sn_lecture r ON r.lecidt = a.lecidt LEFT JOIN sn_loi l ON l.loicod = r.loicod
    LEFT JOIN sn_oritxt o ON o.oritxtcod = t.oritxtcod WHERE t.rowid > ? ORDER BY t.rowid LIMIT 500
  `,
  );
  yield* emit(
    input,
    'texts',
    `
    SELECT rowid AS cursor, 'dosleg:ancien:' || id AS id,
      CASE WHEN origine = 'TA' THEN 'senat:tas:' ELSE 'senat:' END || sesann || ':' || numero AS public_id,
      numero AS number, substr(date_effet, 1, 10) AS date,
      trim(coalesce(type_texte || ' ', '') || coalesce(libelle, '')) AS title, ${url('fichier', '/leg/')} AS official_url,
      ${sourceDetail('a', 'id origine sesann rectifie lecture statut urgence article_type type_texte fichier')} AS detail
    FROM sn_texte_ancien a WHERE rowid > ? ORDER BY rowid LIMIT 500
  `,
  );
  yield* emit(
    input,
    'texts',
    `
    SELECT q.rowid AS cursor, 'dosleg:rap:' || q.rapcod AS id, q.rapnum AS number,
      substr(coalesce(q.date_depot, q.rapdatsea), 1, 10) AS date,
      coalesce(nullif(q.raptil, ''), nullif(q.raptitcou, '')) AS title, ${url('q.rapurl', '/rap/')} AS official_url,
      ${sourceDetail('q', 'rapcod sesann coddenrap typurl rapnum rapnuman numerobis url2 url3 url4 url2txt url3txt url4txt')} AS detail
    FROM sn_rap q WHERE rowid > ? ORDER BY rowid LIMIT 500
  `,
  );
  yield* emit(
    input,
    'texts',
    `
    SELECT d.rowid AS cursor, 'dosleg:doc:' || d.docidt AS id, nullif(lower(l.signet), '') AS dossier_id,
      d.docnum AS number, substr(coalesce(d.docdat, d.date_depot, d.docdatsea), 1, 10) AS date,
      coalesce(nullif(d.docint, ''), nullif(d.doctitcou, '')) AS title, ${url('d.docurl')} AS official_url,
      ${sourceDetail('d', 'docidt typdoccod docnum sesann lecidt docdat date_depot docdatsea')} AS detail
    FROM sn_doc d LEFT JOIN sn_lecture r ON r.lecidt = d.lecidt LEFT JOIN sn_loi l ON l.loicod = r.loicod
    WHERE d.rowid > ? ORDER BY d.rowid LIMIT 500
  `,
  );
}
