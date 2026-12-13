/**
 * @fileoverview Relational schema and cross-chamber reconciliation for an unpublished mirror generation.
 * @module services/parliament/schema
 */
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { object as assembleeObject, uid as assembleeUid } from '../assemblee/assemblee-json.js';
import {
  initializeAmendmentGroupAliases,
  rebuildAmendmentGroupRoutes,
  rebuildAmendmentGroupSpans,
} from '../senat/amendment-groups.js';
import { linkSenatVoteAmendments } from '../senat/vote-amendment-links.js';
import { amendmentNumberKey } from './amendment-number.js';
import { columns, type SourceBatch, type Table } from './source-contract.js';

const integers = new Set([
  'ordinal',
  'delegation',
  'pour',
  'contre',
  'abstention',
  'non_votant',
  'cosigner_count',
]);
const columnType = (name: string): 'TEXT' | 'INTEGER' => (integers.has(name) ? 'INTEGER' : 'TEXT');

/** Primary table definition supplied to the framework's SQLite mirror store. */
export const amendmentColumns = Object.fromEntries(
  ['key', 'source_id', 'revision', ...columns.amendments].map((name) => [name, columnType(name)]),
);

const logicalKeys = {
  members: ['chamber', 'id'],
  organs: ['chamber', 'id'],
  mandates: ['chamber', 'member_id', 'mandate_id'],
  memberships: ['chamber', 'member_id', 'kind', 'membership_id'],
  dossiers: ['chamber', 'id'],
  texts: ['chamber', 'id'],
  dossier_events: ['chamber', 'dossier_id', 'event_id'],
  dossier_event_texts: ['chamber', 'dossier_id', 'event_id', 'text_id', 'role'],
  votes: ['chamber', 'id'],
  vote_dossiers: ['chamber', 'vote_id', 'dossier_id'],
  vote_positions: ['chamber', 'vote_id', 'member_id'],
  vote_groups: ['chamber', 'vote_id', 'group_key'],
  vote_corrections: ['chamber', 'vote_id', 'ordinal'],
  vote_amendments: ['chamber', 'vote_id', 'number'],
  amendments: ['chamber', 'id'],
  amendment_signers: ['chamber', 'amendment_id', 'ordinal'],
  amendment_relations: ['chamber', 'amendment_id', 'kind', 'related_id'],
  reference_values: ['chamber', 'topic', 'code'],
} satisfies { [T in Table]: readonly (typeof columns)[T][number][] };

const indexes: Partial<Record<Table, readonly string[]>> = {
  members: ['id', 'status,name,id', 'senate_hint'],
  organs: ['chamber,id'],
  mandates: ['member_id,start_date'],
  memberships: ['member_id,kind,start_date,end_date', 'organ_id,kind,member_id'],
  dossiers: [
    'id',
    'chamber,slug,legislature',
    'last_date,id',
    'procedure,last_date',
    'state,last_date',
  ],
  texts: ['id', 'public_id', 'dossier_id,date'],
  dossier_events: ['dossier_id,date,ordinal', 'dossier_id,event_id'],
  dossier_event_texts: ['dossier_id,event_id'],
  votes: ['id', 'dossier_id,date,id', 'date,id', 'vote_type,date', 'outcome,date'],
  vote_dossiers: ['dossier_id,chamber,vote_id', 'vote_id,chamber,dossier_id'],
  vote_positions: [
    'vote_id,position,group_code,member_id',
    'member_id,vote_id',
    'vote_id,group_key',
  ],
  vote_groups: ['vote_id,group_key', 'vote_id,group_code'],
  vote_corrections: ['vote_id,ordinal'],
  vote_amendments: ['number,vote_id', 'vote_id', 'amendment_id'],
  amendments: [
    'id',
    'filing_date,id',
    'text_id,filing_date',
    'public_text_id,stage,filing_date',
    'dossier_id,filing_date',
    'author_id,filing_date',
    'group_code,filing_date',
  ],
  amendment_signers: ['amendment_id,ordinal', 'member_id,amendment_id'],
  amendment_relations: ['amendment_id,kind'],
  reference_values: ['topic,chamber,code'],
};

const baseNumberIndexes = [
  [
    'amendments_by_base_number',
    `CREATE INDEX amendments_by_base_number ON amendments((${amendmentNumberKey}),filing_date DESC,id)`,
  ],
  [
    'vote_amendments_by_base_number',
    `CREATE INDEX vote_amendments_by_base_number ON vote_amendments((${amendmentNumberKey}),vote_id)`,
  ],
] as const;

/** Parse a non-negative integer AMELI revision from detail JSON, returning NULL when absent or non-numeric. */
export function senatRevisionSql(alias = ''): string {
  const col = alias ? `${alias}.detail` : 'detail';
  const raw = `trim(json_extract(${col},'$.rev'))`;
  return `CASE WHEN json_type(${col},'$.rev') IN ('text','integer') AND ${raw}<>'' AND ${raw} NOT GLOB '*[^0-9]*' THEN CAST(${raw} AS INTEGER) END`;
}

/** Current mirror store schema version for migrations and overlay-only upgrade checks. */
export const MIRROR_SCHEMA_VERSION = 5;

/** Detect whether a staged snapshot matches the current schema version and search indexes. */
export function hasAmendmentSearchIndexes(db: SqliteHandle): boolean {
  const indexSql = db.prepare<{ sql: string | null }>(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name=?",
  );
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const version = hasTable.get('schema_version')
    ? (db
        .prepare<{ version: number | null }>('SELECT MAX(version) AS version FROM schema_version')
        .get()?.version ?? 0)
    : 0;
  return (
    version >= MIRROR_SCHEMA_VERSION &&
    baseNumberIndexes.every(([name, sql]) => indexSql.get(name)?.sql === sql) &&
    Boolean(hasTable.get('superseded_amendments')) &&
    Boolean(hasTable.get('vote_dossiers')) &&
    Boolean(hasTable.get('amendment_group_routes')) &&
    Boolean(indexSql.get('vote_dossiers_by_dossier_id_chamber_vote_id')?.sql) &&
    Boolean(indexSql.get('vote_dossiers_by_vote_id_chamber_dossier_id')?.sql)
  );
}

/** Drop and recreate base-number expression indexes with the current normalization SQL. */
export function rebuildAmendmentBaseNumberIndexes(db: SqliteHandle): void {
  for (const [name, sql] of baseNumberIndexes) {
    db.exec(`DROP INDEX IF EXISTS ${name}; ${sql}; ANALYZE ${name};`);
  }
}

/** Create the side table holding Sénat amendment IDs superseded by a higher numeric revision. */
export function initializeSupersededAmendments(db: SqliteHandle): void {
  db.exec('CREATE TABLE IF NOT EXISTS superseded_amendments(id TEXT PRIMARY KEY) WITHOUT ROWID');
}

/** Materialize superseded Sénat revision IDs (strictly lower numeric rev on the same text_id and base number). */
export function rebuildSupersededAmendments(db: SqliteHandle): void {
  initializeSupersededAmendments(db);
  const rev = senatRevisionSql();
  db.exec(`
    DELETE FROM superseded_amendments;
    INSERT INTO superseded_amendments(id)
    WITH parsed AS (
      SELECT id,text_id,(${amendmentNumberKey}) AS base_number,${rev} AS rev
      FROM amendments
      WHERE chamber='senat' AND text_id IS NOT NULL AND text_id<>''
        AND number IS NOT NULL AND trim(number)<>''
    ), ranked AS (
      SELECT id,rev,max(rev) OVER (PARTITION BY text_id,base_number) AS max_rev
      FROM parsed WHERE rev IS NOT NULL
    )
    SELECT id FROM ranked WHERE rev<max_rev;
    ANALYZE superseded_amendments;
  `);
}

/** Recompute amendment coverage excluding superseded Sénat revisions. */
export function refreshAmendmentCoverage(db: SqliteHandle): void {
  db.exec(`
    DELETE FROM coverage WHERE family='amendments';
    INSERT INTO coverage
      SELECT a.chamber,'amendments',a.stage,min(a.filing_date),max(a.filing_date),count(*)
      FROM amendments a
      WHERE NOT EXISTS (SELECT 1 FROM superseded_amendments s WHERE s.id=a.id)
      GROUP BY a.chamber,a.stage;
  `);
}

/** Create the vote_dossiers join table and backfill single-dossier links on migrated snapshots. */
export function backfillVoteDossiers(db: SqliteHandle): void {
  ensureTableSchema(db, 'vote_dossiers');
  db.exec(`
    INSERT OR IGNORE INTO vote_dossiers(source_id,revision,vote_id,chamber,dossier_id,vote_link)
    SELECT v.source_id,v.revision,v.id,v.chamber,v.dossier_id,v.vote_link
    FROM votes v
    WHERE v.dossier_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM dossiers d WHERE d.chamber=v.chamber AND d.id=v.dossier_id);
    ANALYZE vote_dossiers;
  `);
}

/** Index existing Assemblée dossiers by DiscussionSeancePublique_Type reunionRef. */
export function assembleeDossiersBySeance(
  db: SqliteHandle,
  dossierIds: ReadonlySet<string>,
): Map<string, Set<string>> {
  const dossiersBySeance = new Map<string, Set<string>>();
  if (dossierIds.size === 0) return dossiersBySeance;
  const events = db
    .prepare<{ dossier_id: string; detail: string }>(
      `SELECT dossier_id,detail FROM dossier_events WHERE chamber='assemblee' AND json_extract(detail,'$."@xsi:type"')='DiscussionSeancePublique_Type' AND json_extract(detail,'$.reunionRef') IS NOT NULL`,
    )
    .all();
  for (const event of events) {
    if (!dossierIds.has(event.dossier_id)) continue;
    const seanceRef = assembleeUid(assembleeObject(JSON.parse(event.detail)).reunionRef);
    if (!seanceRef) continue;
    const dossiers = dossiersBySeance.get(seanceRef);
    if (dossiers) dossiers.add(event.dossier_id);
    else dossiersBySeance.set(seanceRef, new Set([event.dossier_id]));
  }
  return dossiersBySeance;
}

/** Upgrade stored Sénat text public_ids (adopted vs deposited, non-positive/external cleanup) and repair legacy /leg/leg/ URLs. */
export function migrateSenatTexts(db: SqliteHandle): void {
  db.exec(`
    UPDATE texts
    SET official_url = 'https://www.senat.fr/leg/' || substr(official_url, 30)
    WHERE chamber = 'senat'
      AND (id LIKE 'dosleg:ancien:%' OR id LIKE 'dosleg:texte:%')
      AND official_url LIKE 'https://www.senat.fr/leg/leg/%';

    UPDATE texts
    SET public_id = NULL
    WHERE chamber = 'senat'
      AND id LIKE 'dosleg:texte:%'
      AND public_id IS NOT NULL
      AND (
        number IS NULL
        OR number = ''
        OR number GLOB '*[^0-9]*'
        OR CAST(number AS INTEGER) <= 0
      );

    UPDATE texts
    SET public_id = NULL
    WHERE chamber = 'senat'
      AND id LIKE 'dosleg:texte:%'
      AND public_id IS NOT NULL
      AND coalesce(json_extract(detail, '$.typurl'), '') = 'E'
      AND lower(coalesce(official_url, '')) NOT LIKE '%senat.fr%';

    UPDATE texts
    SET public_id = 'senat:tas:' || substr(public_id, 7)
    WHERE chamber = 'senat'
      AND id LIKE 'dosleg:texte:%'
      AND public_id LIKE 'senat:%'
      AND public_id NOT LIKE 'senat:tas:%'
      AND (
        (
          official_url LIKE 'https://www.senat.fr/leg/%'
          AND (
            lower(trim(substr(official_url, 26))) LIKE 'tas%'
            OR lower(trim(substr(official_url, 26))) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]/ta*'
          )
        )
        OR (
          nullif(trim(coalesce(official_url, '')), '') IS NULL
          AND CAST(json_extract(detail, '$.oritxtcod') AS TEXT) IN ('2','6','7','8','9','11','27','31','34','40','42','43')
        )
      );

    UPDATE texts
    SET public_id = 'senat:tas:' || substr(public_id, 7)
    WHERE chamber = 'senat'
      AND id LIKE 'dosleg:ancien:%'
      AND public_id LIKE 'senat:%'
      AND public_id NOT LIKE 'senat:tas:%'
      AND json_extract(detail, '$.origine') = 'TA';

    ANALYZE texts;
  `);
}

/** Backfill sitting-level seance_ref dossier links on unlinked ordinary Assemblée votes. */
export function backfillAssembleeSeanceVotes(db: SqliteHandle): void {
  const dossierIds = new Set(
    db
      .prepare<{ id: string }>("SELECT id FROM dossiers WHERE chamber='assemblee'")
      .all()
      .map(({ id }) => id),
  );
  const dossiersBySeance = assembleeDossiersBySeance(db, dossierIds);
  if (dossiersBySeance.size === 0) return;

  const candidates = db
    .prepare<{ source_id: string; revision: string; id: string; detail: string }>(`
      SELECT v.source_id, v.revision, v.id, v.detail
      FROM votes v
      WHERE v.chamber = 'assemblee'
        AND v.vote_type = 'ordinaire'
        AND v.dossier_id IS NULL
        AND v.vote_link IS NULL
        AND v.detail IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM vote_dossiers vd
          WHERE vd.chamber = 'assemblee' AND vd.vote_id = v.id
        )
    `)
    .all();

  const insertLink = db.prepare(
    "INSERT OR IGNORE INTO vote_dossiers(source_id,revision,vote_id,chamber,dossier_id,vote_link) VALUES (?,?,?,'assemblee',?,'seance_ref')",
  );
  const updateVote = db.prepare(
    "UPDATE votes SET dossier_id=?, vote_link='seance_ref' WHERE chamber='assemblee' AND id=? AND dossier_id IS NULL AND vote_link IS NULL",
  );

  for (const vote of candidates) {
    const detail = assembleeObject(JSON.parse(vote.detail));
    if (assembleeUid(assembleeObject(assembleeObject(detail.objet).dossierLegislatif).dossierRef))
      continue;
    const seanceRef = assembleeUid(detail.seanceRef);
    const sittingDossiers = seanceRef ? dossiersBySeance.get(seanceRef) : undefined;
    if (sittingDossiers?.size !== 1) continue;
    const [dossierId] = sittingDossiers;
    if (!dossierId) continue;
    insertLink.run(vote.source_id, vote.revision, vote.id, dossierId);
    updateVote.run(dossierId, vote.id);
  }
  db.exec('ANALYZE votes; ANALYZE vote_dossiers;');
}

/** Install search keys on both full and overlay-only staged generations. */
export function initializeAmendmentSearchIndexes(db: SqliteHandle): void {
  rebuildAmendmentBaseNumberIndexes(db);
  initializeAmendmentGroupAliases(db);
  db.exec('ANALYZE amendments_by_group_label_date;');
}

function ensureTableSchema(db: SqliteHandle, table: Table): void {
  const key = logicalKeys[table];
  if (table !== 'amendments') {
    const names: readonly string[] = columns[table];
    const fields = names.map(
      (name) =>
        `"${name}" ${columnType(name)}${key.some((column) => column === name) ? ' NOT NULL' : ''}`,
    );
    db.exec(
      `CREATE TABLE IF NOT EXISTS ${table}(source_id TEXT NOT NULL,revision TEXT NOT NULL,${fields.join(',')})`,
    );
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_key ON ${table}(${key.join(',')})`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${table}_source ON ${table}(source_id)`);
  for (const spec of indexes[table] ?? []) {
    db.exec(
      `CREATE INDEX IF NOT EXISTS ${table}_by_${spec.replaceAll(',', '_')} ON ${table}(${spec})`,
    );
  }
}

/** Install related tables and access paths beside the framework-owned amendments table. */
export function initializeSchema(db: SqliteHandle): void {
  for (const table of Object.keys(logicalKeys) as Table[]) {
    ensureTableSchema(db, table);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_bridge(an_id TEXT PRIMARY KEY, sn_id TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS dossier_bridge(an_id TEXT PRIMARY KEY, sn_id TEXT UNIQUE NOT NULL, link_source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS coverage(chamber TEXT, family TEXT, stage TEXT, first_date TEXT, last_date TEXT, records INTEGER NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS members_fts USING fts5(name,content='members',tokenize='unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE IF NOT EXISTS dossiers_fts USING fts5(title,content='dossiers',tokenize='unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE IF NOT EXISTS votes_fts USING fts5(title,content='votes',tokenize='unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE IF NOT EXISTS amendment_articles USING fts5(article,content='amendments',tokenize='unicode61 remove_diacritics 2');
  `);
  initializeSupersededAmendments(db);
  initializeAmendmentSearchIndexes(db);
}

/** Persist a normalized auxiliary batch; the framework owns amendment upserts and their FTS triggers. */
export function insertBatch(db: SqliteHandle, batch: SourceBatch): void {
  if (batch.table === 'amendments')
    throw new Error('Amendments must be written through the mirror runner.');
  const names: readonly string[] = columns[batch.table];
  const fields = ['source_id', 'revision', ...names];
  const insert = db.prepare(
    `INSERT INTO ${batch.table}(${fields.map((name) => `"${name}"`).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
  );
  db.transaction(() => {
    for (const row of batch.rows) {
      const values: Partial<Record<string, SqlValue>> = row;
      insert.run(batch.sourceId, batch.revision, ...names.map((name) => values[name] ?? null));
    }
  });
}

interface DossierLink {
  hint: string;
  id: string;
}
function bridgeDossiers(db: SqliteHandle) {
  db.exec('DELETE FROM dossier_bridge');
  const insert = db.prepare('INSERT INTO dossier_bridge(an_id,sn_id,link_source) VALUES(?,?,?)');
  const sn = db.prepare<{ id: string }>("SELECT id FROM dossiers WHERE chamber='senat' AND id=?");
  const byId = db.prepare<{ id: string }>(
    "SELECT id FROM dossiers WHERE chamber='assemblee' AND id=?",
  );
  const bySlug = db.prepare<{ id: string }>(
    "SELECT id FROM dossiers WHERE chamber='assemblee' AND slug=? AND legislature=?",
  );
  const taken = db.prepare('SELECT 1 FROM dossier_bridge WHERE an_id=? OR sn_id=?');
  const anHints = db
    .prepare<DossierLink>(
      "SELECT id,senate_hint hint FROM dossiers WHERE chamber='assemblee' AND senate_hint IS NOT NULL",
    )
    .all();
  const snHints = db
    .prepare<DossierLink>(
      "SELECT id,assembly_hint hint FROM dossiers WHERE chamber='senat' AND assembly_hint IS NOT NULL",
    )
    .all();
  for (const [source, hints] of [
    ['senatChemin', anHints],
    ['url_an', snHints],
  ] as const) {
    const pairs: [string, string][] = [];
    for (const { id, hint } of hints) {
      if (source === 'senatChemin') {
        const signet = hint
          .split('/')
          .at(-1)
          ?.replace(/\.html$/i, '')
          .toLowerCase();
        if (signet && sn.get(signet)) pairs.push([id, signet]);
      } else {
        const match = /(?:^|\/)(?:dyn\/)?(\d+)\/dossiers\/([^/?#]+?)(?:\.asp)?(?:[?#].*)?$/i.exec(
          hint,
        );
        const key = match?.[2] ?? hint;
        // Assemblée slugs are stored lowercased; url_an can carry them in any case.
        const candidates = key.toUpperCase().startsWith('DLR')
          ? byId.all(key.toUpperCase())
          : bySlug.all(key.toLowerCase(), match?.[1] ?? '17');
        if (candidates.length === 1 && candidates[0]) pairs.push([candidates[0].id, id]);
      }
    }
    const counts = new Map<string, number>();
    for (const pair of pairs) for (const id of pair) counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const [an, snId] of pairs)
      if (counts.get(an) === 1 && counts.get(snId) === 1 && !taken.get(an, snId))
        insert.run(an, snId, source);
  }
}

/** Reconcile only explicit identifiers and memberships valid on the roll-call date. */
export function finalizeGeneration(db: SqliteHandle): void {
  db.transaction(() => {
    db.exec(`DELETE FROM member_bridge;
      INSERT INTO member_bridge SELECT a.id,s.id FROM members a JOIN members s ON s.chamber='senat' AND s.id=a.senate_hint WHERE a.chamber='assemblee';`);
    bridgeDossiers(db);
    linkSenatVoteAmendments(db);
    rebuildAmendmentGroupSpans(db);
    rebuildAmendmentGroupRoutes(db);
    rebuildSupersededAmendments(db);
    db.exec(`
      UPDATE members AS m SET
        first_date=(SELECT MIN(start_date) FROM mandates WHERE member_id=m.id),
        last_date=CASE WHEN m.status='former' THEN (SELECT MAX(end_date) FROM mandates WHERE member_id=m.id) END,
        group_code=(SELECT organ_id FROM memberships WHERE member_id=m.id AND kind='group' ORDER BY start_date DESC, membership_id DESC LIMIT 1),
        group_name=COALESCE((SELECT label FROM memberships WHERE member_id=m.id AND kind='group' ORDER BY start_date DESC,membership_id DESC LIMIT 1),group_name)
        WHERE m.chamber='senat';
      UPDATE vote_positions AS p SET group_code=(
        SELECT CASE WHEN COUNT(DISTINCT m.organ_id)=1 THEN NULLIF(MIN(m.organ_id),'AUCUN') END
        FROM votes v JOIN memberships m ON m.member_id=p.member_id AND m.kind='group'
        WHERE v.id=p.vote_id AND m.chamber=p.chamber AND v.date IS NOT NULL
        AND (m.start_date IS NULL OR m.start_date<=v.date) AND (m.end_date IS NULL OR m.end_date>=v.date)
      ) WHERE p.chamber='senat';
      DELETE FROM vote_groups WHERE chamber='senat';
      INSERT INTO vote_groups(source_id,revision,vote_id,chamber,group_key,group_code,provenance,pour,contre,abstention,non_votant)
        SELECT source_id,MAX(revision),vote_id,chamber,COALESCE(group_code,'unresolved'),group_code,'derived',
               sum(position='pour'),sum(position='contre'),sum(position='abstention'),sum(position='non_votant')
        FROM vote_positions WHERE chamber='senat' GROUP BY vote_id,group_code;
      UPDATE vote_groups SET majority=CASE
        WHEN pour>max(contre,abstention,non_votant) THEN 'pour'
        WHEN contre>max(pour,abstention,non_votant) THEN 'contre'
        WHEN abstention>max(pour,contre,non_votant) THEN 'abstention'
        WHEN non_votant>max(pour,contre,abstention) THEN 'non_votant' END
        WHERE chamber='senat' AND group_code IS NOT NULL;
      INSERT INTO members_fts(members_fts) VALUES('rebuild');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES('rebuild');
      INSERT INTO votes_fts(votes_fts) VALUES('rebuild');
      INSERT INTO amendment_articles(amendment_articles) VALUES('rebuild');
      DELETE FROM coverage;
      INSERT INTO coverage SELECT chamber,'members',NULL,min(first_date),max(last_date),count(*) FROM members WHERE status IN ('current','former') GROUP BY chamber;
      INSERT INTO coverage SELECT chamber,'dossiers',NULL,min(last_date),max(last_date),count(*) FROM dossiers GROUP BY chamber;
      INSERT INTO coverage SELECT chamber,'votes',NULL,min(date),max(date),count(*) FROM votes GROUP BY chamber;
    `);
    refreshAmendmentCoverage(db);
    db.exec('ANALYZE;');
  });
}
