/**
 * @fileoverview Normalize sources into a private, validated framework SQLite generation.
 * @module services/mirror/generation
 */
import {
  defineMirror,
  type MirrorRow,
  type SqliteHandle,
  sqliteMirrorStore,
} from '@cyanheads/mcp-ts-core/mirror';
import { normalizeAssembleeAmendment } from '../assemblee/normalize-assemblee-amendment.js';
import { readAssemblee } from '../assemblee/read-assemblee.js';
import { assembleeAmendmentLookup } from '../parliament/assemblee-amendment-lookup.js';
import {
  amendmentColumns,
  backfillAssembleeSeanceVotes,
  backfillVoteDossiers,
  finalizeGeneration,
  initializeAmendmentSearchIndexes,
  initializeSchema,
  insertBatch,
  MIRROR_SCHEMA_VERSION,
  migrateSenatTexts,
  rebuildAmendmentBaseNumberIndexes,
  rebuildSupersededAmendments,
  refreshAmendmentCoverage,
} from '../parliament/schema.js';
import {
  columns,
  type SourceBatch,
  type SourceId,
  type Table,
} from '../parliament/source-contract.js';
import { rebuildAmendmentGroupRoutes } from '../senat/amendment-groups.js';
import { readSenat } from '../senat/read-senat.js';
import type { SourceStatus } from './catalog.js';
import type { Publication } from './publication-feed.js';
import type { ArchiveSource, SourceCopy } from './source-files.js';
import { statusTable, writeSourceStatus } from './writer-catalog.js';

const expectedTables = {
  'an-amo20': ['members', 'organs', 'mandates'],
  'an-dossiers': ['dossiers', 'texts', 'dossier_events'],
  'an-scrutins': ['votes', 'vote_positions', 'vote_groups'],
  'an-amendements': ['amendments'],
  'sn-general': ['members'],
  'sn-histogroupes': ['memberships'],
  'sn-coms': ['memberships'],
  'sn-elusen': ['mandates'],
  'sn-dosleg': ['dossiers', 'texts', 'dossier_events', 'votes', 'vote_positions'],
  'sn-ameli': ['amendments'],
} satisfies Record<ArchiveSource, readonly Table[]>;

/** A source failed to complete validation before the staged database could be published. */
export class SourceImportError extends Error {
  readonly sourceId: SourceId;
  constructor(sourceId: SourceId, cause: unknown) {
    super(`Unable to import ${sourceId}`, { cause });
    this.sourceId = sourceId;
  }
}

const amendmentFields = Object.keys(amendmentColumns);
const sameAmendment = `SELECT ${amendmentFields.map((name) => `"${name}" IS ?`).join(' AND ')} AS same FROM amendments WHERE key = ?`;

function amendmentRows(
  db: SqliteHandle,
  batch: Extract<SourceBatch, { table: 'amendments' }>,
  replacing = false,
): MirrorRow[] {
  // A replacement overwrites the stored revision, so only fresh imports check for conflicts.
  const same = replacing ? undefined : db.prepare<{ same: number }>(sameAmendment);
  const records = new Map<string, MirrorRow>();
  for (const row of batch.rows) {
    if (
      typeof row.id !== 'string' ||
      !row.id ||
      (row.chamber !== 'assemblee' && row.chamber !== 'senat')
    )
      throw new Error('Amendment is missing its chamber or upstream UID');
    const key = JSON.stringify([row.chamber, row.id]);
    const record = { ...row, key, source_id: batch.sourceId, revision: batch.revision };
    if (same) {
      const values: MirrorRow = record;
      const current = same.get(...amendmentFields.map((field) => values[field] ?? null), key);
      const prior = records.get(key);
      if (
        (current && !current.same) ||
        (prior &&
          amendmentFields.some((field) => (prior[field] ?? null) !== (values[field] ?? null)))
      )
        throw new Error('Conflicting duplicate amendment UID');
    }
    records.set(key, record);
  }
  return [...records.values()];
}

function* applyPublications(db: SqliteHandle, rows: Iterable<Publication>) {
  const lookup = assembleeAmendmentLookup(db);
  const current = db.prepare<{ revision: string; source_id: string }>(
    'SELECT revision,source_id FROM amendments WHERE key = ?',
  );
  const deleteSigners = db.prepare(
    "DELETE FROM amendment_signers WHERE chamber = 'assemblee' AND amendment_id = ?",
  );
  const deleteRelations = db.prepare(
    "DELETE FROM amendment_relations WHERE chamber = 'assemblee' AND amendment_id = ?",
  );
  for (const row of rows) {
    const prior = current.get(JSON.stringify(['assemblee', row.id]));
    if (prior?.source_id === 'an-publication' && prior.revision >= row.published_at) continue;
    const source = { sourceId: 'an-publication', revision: row.published_at } as const;
    const batches = normalizeAssembleeAmendment(JSON.parse(row.payload), source, lookup);
    deleteSigners.run(row.id);
    deleteRelations.run(row.id);
    for (const batch of batches) {
      if (batch.table === 'amendments') yield { records: amendmentRows(db, batch, true) };
      else insertBatch(db, batch);
    }
  }
}

/** Verify relational, FTS, and file integrity on a writable private snapshot. */
function verifyStage(db: SqliteHandle): void {
  const check = db.prepare<{ quick_check: string }>('PRAGMA quick_check').all();
  if (check.length !== 1 || check[0]?.quick_check !== 'ok')
    throw new Error('Staged SQLite quick_check failed');
  const children = [
    ['mandates', 'members', 'member_id', 'id'],
    ['memberships', 'members', 'member_id', 'id'],
    ['dossier_events', 'dossiers', 'dossier_id', 'id'],
    ['dossier_event_texts', 'dossiers', 'dossier_id', 'id'],
    ['vote_dossiers', 'votes', 'vote_id', 'id'],
    ['vote_dossiers', 'dossiers', 'dossier_id', 'id'],
    ['vote_positions', 'votes', 'vote_id', 'id'],
    ['vote_corrections', 'votes', 'vote_id', 'id'],
    ['vote_amendments', 'votes', 'vote_id', 'id'],
    ['amendment_signers', 'amendments', 'amendment_id', 'id'],
    ['amendment_relations', 'amendments', 'amendment_id', 'id'],
  ] as const;
  for (const [child, parent, fk, pk] of children) {
    if (
      db
        .prepare(
          `SELECT 1 FROM ${child} c WHERE NOT EXISTS (SELECT 1 FROM ${parent} p WHERE p.chamber = c.chamber AND p.${pk} = c.${fk}) LIMIT 1`,
        )
        .get()
    )
      throw new Error(`Invalid parent relationship in ${child}`);
  }
  for (const name of ['members_fts', 'dossiers_fts', 'votes_fts', 'amendments_fts'])
    db.exec(`INSERT INTO ${name}(${name},rank) VALUES ('integrity-check',1)`);
}

/** Build a complete snapshot or overlay a copied snapshot in isolation. */
export async function buildGeneration(options: {
  path: string;
  generation: string;
  copies: readonly SourceCopy[];
  publications: Iterable<Publication>;
  statuses: SourceStatus[];
  signal: AbortSignal;
  overlayOnly: boolean;
}): Promise<void> {
  const { path, generation, copies, signal, statuses, overlayOnly } = options;
  const mirror = defineMirror({
    name: 'france-parliament',
    store: sqliteMirrorStore({
      path,
      table: 'amendments',
      primaryKey: 'key',
      columns: amendmentColumns,
      fts: ['search_text'],
      version: MIRROR_SCHEMA_VERSION,
      migrations: [
        {
          version: 1,
          up(db) {
            initializeSchema(db);
            db.exec(statusTable);
          },
        },
        { version: 2, up: initializeAmendmentSearchIndexes },
        {
          version: 3,
          up(db) {
            rebuildAmendmentBaseNumberIndexes(db);
            rebuildSupersededAmendments(db);
            refreshAmendmentCoverage(db);
            backfillVoteDossiers(db);
          },
        },
        { version: 4, up: rebuildAmendmentGroupRoutes },
        {
          version: 5,
          up(db) {
            migrateSenatTexts(db);
            backfillAssembleeSeanceVotes(db);
          },
        },
      ],
    }),
    syncLeaseTtlMs: 30 * 60 * 1000,
    async *sync() {
      const db = await mirror.raw();
      for (const copy of copies) {
        const skipped = new Map<string, number>();
        const counts = new Map<Table, number>();
        try {
          const reader = copy.id.startsWith('an-') ? readAssemblee : readSenat;
          for await (const batch of reader({
            sourceId: copy.id,
            path: copy.file,
            revision: copy.revision,
            signal,
            db,
            skip(reason: string, count = 1) {
              skipped.set(reason, (skipped.get(reason) ?? 0) + count);
            },
          })) {
            signal.throwIfAborted();
            if (batch.sourceId !== copy.id || batch.revision !== copy.revision)
              throw new Error('Reader returned a batch for the wrong source revision');
            counts.set(batch.table, (counts.get(batch.table) ?? 0) + batch.rows.length);
            if (batch.table === 'amendments') yield { records: amendmentRows(db, batch) };
            else insertBatch(db, batch);
          }
          if (expectedTables[copy.id].some((table) => !counts.get(table)))
            throw new Error('Source lacks an expected non-empty data family');
        } catch (error) {
          signal.throwIfAborted();
          throw new SourceImportError(copy.id, error);
        }
        const status = statuses.find((row) => row.source_id === copy.id);
        if (!status) throw new Error(`Missing source status for ${copy.id}`);
        if (status.revision !== copy.revision) status.last_success = new Date().toISOString();
        Object.assign(status, {
          revision: copy.revision,
          published_at: copy.publishedAt,
          etag: copy.etag,
          last_modified: copy.lastModified,
          md5: copy.md5,
          skipped: JSON.stringify(Object.fromEntries(skipped)),
        });
      }
      try {
        for (const batch of applyPublications(db, options.publications)) {
          signal.throwIfAborted();
          yield batch;
        }
      } catch (error) {
        signal.throwIfAborted();
        throw new SourceImportError('an-publication', error);
      }
    },
  });
  try {
    await mirror.runSync({ mode: overlayOnly ? 'refresh' : 'init', signal });
    signal.throwIfAborted();
    const db = await mirror.raw();
    if (overlayOnly) {
      refreshAmendmentCoverage(db);
      const scrutins = statuses.find((source) => source.source_id === 'an-scrutins');
      if (scrutins) {
        const unlinked =
          db
            .prepare<{ total: number }>(
              "SELECT count(*) AS total FROM votes v WHERE v.chamber='assemblee' AND NOT EXISTS (SELECT 1 FROM vote_dossiers vd WHERE vd.chamber='assemblee' AND vd.vote_id=v.id)",
            )
            .get()?.total ?? 0;
        const parsed: Record<string, unknown> = scrutins.skipped
          ? JSON.parse(scrutins.skipped)
          : {};
        if (unlinked > 0) parsed.an_vote_without_dossier = unlinked;
        else delete parsed.an_vote_without_dossier;
        scrutins.skipped = JSON.stringify(parsed);
      }
    } else finalizeGeneration(db);
    const feed = statuses.find((source) => source.source_id === 'an-publication');
    if (!feed) throw new Error('Missing status for the Assemblée publication feed');
    const latest =
      db
        .prepare<{ revision: string | null }>(
          "SELECT max(revision) AS revision FROM amendments WHERE source_id='an-publication'",
        )
        .get()?.revision ?? null;
    if (latest !== feed.revision) feed.last_success = new Date().toISOString();
    Object.assign(feed, { revision: latest, published_at: latest });
    db.transaction(() => {
      for (const source of statuses) {
        const counts = new Map<string, number>();
        for (const table of Object.keys(columns)) {
          const total = db
            .prepare<{ total: number }>(
              `SELECT count(*) AS total FROM ${table} WHERE source_id = ?`,
            )
            .get(source.source_id)?.total;
          if (total) counts.set(table, total);
        }
        source.rows = JSON.stringify(Object.fromEntries(counts));
        source.generation = generation;
        writeSourceStatus(db, source);
      }
    });
    verifyStage(db);
    const checkpoint = db.prepare<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy !== 0) throw new Error('Staged SQLite WAL is still busy');
    // Readers open the published file read-only. A WAL-mode database can require
    // writable sidecars even after its last frame has been checkpointed.
    const journal = db.prepare<{ journal_mode: string }>('PRAGMA journal_mode=DELETE').get();
    if (journal?.journal_mode !== 'delete') throw new Error('Could not seal the SQLite snapshot.');
  } finally {
    await mirror.close();
  }
}
