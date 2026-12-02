/** @fileoverview Writer lease and atomic promotion of validated generation files. */
import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import type { SourceId } from '../parliament/source-contract.js';
import { type SourceStatus, sqliteOpener } from './catalog.js';
import { publicationBase, sources } from './source-files.js';

const leaseMs = 30 * 60 * 1000;

export const statusTable = `CREATE TABLE IF NOT EXISTS source_status (
  source_id TEXT PRIMARY KEY, revision TEXT, published_at TEXT, etag TEXT, last_modified TEXT,
  md5 TEXT, last_success TEXT, last_attempt TEXT, last_error TEXT, skipped TEXT NOT NULL DEFAULT '{}',
  rows TEXT NOT NULL DEFAULT '{}', generation TEXT, dataset_url TEXT NOT NULL, producer TEXT NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0
)`;

export interface WriterCatalog {
  close(): void;
  db: SqliteHandle;
  fenced<T>(fn: () => T): T;
  generation(): string | null;
}

/** A running bulk or incremental job already holds the catalog writer lease. */
export class WriterBusy extends Error {
  constructor() {
    super('The mirror catalog already has a writer');
  }
}

/** Acquire the only lease that can change active publication or source metadata. */
export async function openWriterCatalog(dir: string): Promise<WriterCatalog> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const db = (await sqliteOpener())(join(dir, 'catalog.sqlite'), false);
  const owner = randomUUID();
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY CHECK (id = 1), generation TEXT);
        INSERT OR IGNORE INTO active VALUES (1, NULL);
        CREATE TABLE IF NOT EXISTS writer_lease (id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT, expires INTEGER NOT NULL);
        INSERT OR IGNORE INTO writer_lease VALUES (1, NULL, 0);
        ${statusTable};
        CREATE TABLE IF NOT EXISTS source_copies (
          id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, revision TEXT NOT NULL, publishedAt TEXT,
          etag TEXT, lastModified TEXT, md5 TEXT
        );
        CREATE TABLE IF NOT EXISTS staged_copies AS SELECT * FROM source_copies WHERE 0;
        CREATE UNIQUE INDEX IF NOT EXISTS staged_copies_id ON staged_copies(id);
        CREATE TABLE IF NOT EXISTS generations (id TEXT PRIMARY KEY, published_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS publication_queue (
          id TEXT NOT NULL, published_at TEXT NOT NULL, payload TEXT, retry_at TEXT, last_error TEXT,
          PRIMARY KEY (id, published_at)
        );`);
      const now = Date.now();
      const acquired = db
        .prepare('UPDATE writer_lease SET owner = ?, expires = ? WHERE id = 1 AND expires <= ?')
        .run(owner, now + leaseMs, now);
      if (!acquired.changes) throw new WriterBusy();
      const insert = db.prepare(
        'INSERT OR IGNORE INTO source_status(source_id,dataset_url,producer) VALUES (?,?,?)',
      );
      for (const [id, source] of Object.entries(sources))
        insert.run(id, source.dataset, source.producer);
      insert.run(
        'an-publication',
        `${publicationBase}list-publication/publication_j.csv`,
        'Assemblée nationale',
      );
    }, 'immediate');
  } catch (error) {
    db.close();
    throw error;
  }

  const fenced = <T>(fn: () => T): T =>
    db.transaction(() => {
      const now = Date.now();
      const renewed = db
        .prepare('UPDATE writer_lease SET expires = ? WHERE id = 1 AND owner = ? AND expires > ?')
        .run(now + leaseMs, owner, now);
      if (!renewed.changes) throw new Error('Mirror catalog writer lease expired');
      return fn();
    }, 'immediate');

  return {
    db,
    fenced,
    generation: () =>
      db.prepare<{ generation: string | null }>('SELECT generation FROM active WHERE id = 1').get()
        ?.generation ?? null,
    close() {
      try {
        db.prepare(
          'UPDATE writer_lease SET owner = NULL, expires = 0 WHERE id = 1 AND owner = ?',
        ).run(owner);
      } finally {
        db.close();
      }
    },
  };
}

/** Refresh metadata can change independently of the last verified source revision. */
export function recordAttempt(catalog: WriterCatalog, id: SourceId, error: string | null): void {
  catalog.fenced(() =>
    catalog.db
      .prepare('UPDATE source_status SET last_attempt = ?, last_error = ? WHERE source_id = ?')
      .run(new Date().toISOString(), error, id),
  );
}

/** Persist one status row in either the staged snapshot or catalog. */
export function writeSourceStatus(db: SqliteHandle, status: SourceStatus): void {
  const fields = [
    'source_id',
    'revision',
    'published_at',
    'etag',
    'last_modified',
    'md5',
    'last_success',
    'last_attempt',
    'last_error',
    'skipped',
    'rows',
    'generation',
    'dataset_url',
    'producer',
    'pending',
  ] as const satisfies readonly (keyof SourceStatus)[];
  const values: SqlValue[] = fields.map((key) => status[key]);
  db.prepare(
    `INSERT OR REPLACE INTO source_status (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})`,
  ).run(...values);
}

/** Reclaim retired generations with no readers. A read transaction holds the catalog shared lock until its snapshot closes. */
export function reclaimGenerations(catalog: WriterCatalog, dir: string): void {
  catalog.fenced(() => {
    const rows = catalog.db
      .prepare<{ id: string }>(
        'SELECT id FROM generations WHERE id <> (SELECT generation FROM active WHERE id = 1) ORDER BY published_at DESC, id DESC',
      )
      .all();
    const forget = catalog.db.prepare('DELETE FROM generations WHERE id = ?');
    for (const row of rows.slice(1)) {
      const file = join(dir, 'generations', `${row.id}.sqlite`);
      if (existsSync(file)) unlinkSync(file);
      forget.run(row.id);
    }
  });
}
