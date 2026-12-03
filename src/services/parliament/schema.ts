/**
 * @fileoverview Relational schema and cross-chamber reconciliation for an unpublished mirror generation.
 * @module services/parliament/schema
 */
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import {
  initializeAmendmentGroupAliases,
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

/** Detect a staged search schema without depending on framework metadata. */
export function hasAmendmentSearchIndexes(db: SqliteHandle): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='amendments_by_base_number'",
      )
      .get(),
  );
}

/** Install search keys on both full and overlay-only staged generations. */
export function initializeAmendmentSearchIndexes(db: SqliteHandle): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS amendments_by_base_number
      ON amendments((${amendmentNumberKey}),filing_date DESC,id);
    CREATE INDEX IF NOT EXISTS vote_amendments_by_base_number
      ON vote_amendments((${amendmentNumberKey}),vote_id);
  `);
  initializeAmendmentGroupAliases(db);
  db.exec(`
    ANALYZE amendments_by_base_number;
    ANALYZE amendments_by_group_label_date;
    ANALYZE vote_amendments_by_base_number;
  `);
}

/** Install related tables and access paths beside the framework-owned amendments table. */
export function initializeSchema(db: SqliteHandle): void {
  for (const [table, key] of Object.entries(logicalKeys)) {
    if (table !== 'amendments') {
      const names: readonly string[] = columns[table as Table];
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
  }
  for (const [table, specs] of Object.entries(indexes)) {
    for (const spec of specs)
      db.exec(
        `CREATE INDEX IF NOT EXISTS ${table}_by_${spec.replaceAll(',', '_')} ON ${table}(${spec})`,
      );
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
      INSERT INTO coverage SELECT chamber,'amendments',stage,min(filing_date),max(filing_date),count(*) FROM amendments GROUP BY chamber,stage;
      ANALYZE;
    `);
  });
}
