/**
 * @fileoverview Published generation selection and source status for readers.
 * @module services/mirror/catalog
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { configurationError } from '@cyanheads/mcp-ts-core/errors';
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';

export interface SourceStatus {
  dataset_url: string;
  etag: string | null;
  generation: string | null;
  last_attempt: string | null;
  last_error: string | null;
  last_modified: string | null;
  last_success: string | null;
  md5: string | null;
  pending: number;
  producer: string;
  published_at: string | null;
  revision: string | null;
  rows: string;
  skipped: string;
  source_id: string;
}

/**
 * Resolve the same persistent path for the server, npm CLI and bundle. A leading `~` expands to
 * the home directory. Throws a configuration error for any other relative `FRPARL_DATA_DIR`, since
 * each process would resolve it against its own working directory and read a different mirror.
 */
export function mirrorDataDir(): string {
  const configured = process.env.FRPARL_DATA_DIR?.trim();
  if (!configured) return join(homedir(), '.local', 'share', 'france-parliament-mcp-server');
  const path = configured.replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(path)) {
    throw configurationError(
      `FRPARL_DATA_DIR must be an absolute path; got "${configured}". Set the same absolute path for the mirror CLI and the MCP client.`,
    );
  }
  return resolve(path);
}

/** Open SQLite using a runtime builtin, including on native-addon-free installs. */
export async function sqliteOpener(): Promise<(path: string, readOnly: boolean) => SqliteHandle> {
  const { DatabaseSync } = await import('node:sqlite');
  return (path, readOnly) => {
    const db = new DatabaseSync(path, { readOnly, timeout: 10000 });
    return {
      exec: (sql) => db.exec(sql),
      close: () => db.close(),
      prepare: <T>(sql: string) => {
        const statement = db.prepare(sql);
        return {
          all: (...args) => statement.all(...args) as T[],
          get: (...args) => statement.get(...args) as T | undefined,
          run: (...args) => {
            const result = statement.run(...args);
            return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
          },
        };
      },
      transaction: (fn, mode) => {
        db.exec(mode === 'immediate' ? 'BEGIN IMMEDIATE' : 'BEGIN');
        try {
          const value = fn();
          db.exec('COMMIT');
          return value;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    };
  };
}

/** Read the active generation using the caller's catalog handle. */
export function activeGeneration(db: SqliteHandle): string | null {
  return (
    db.prepare<{ generation: string | null }>('SELECT generation FROM active WHERE id = 1').get()
      ?.generation ?? null
  );
}

/** Read source metadata in source-ID order. */
export function sourceStatusRows(db: SqliteHandle): SourceStatus[] {
  return db
    .prepare<SourceStatus>(
      'SELECT source_id,revision,published_at,etag,last_modified,md5,last_success,last_attempt,last_error,skipped,rows,generation,dataset_url,producer,pending FROM source_status ORDER BY source_id',
    )
    .all();
}

/** Pin one published SQLite file for a synchronous read, including all joins and counts. */
export async function withSnapshot<T>(
  read: (
    db: SqliteHandle,
    generation: string,
    sourceStatus: () => SourceStatus[],
    publishedAt: () => string,
  ) => T,
  dataDir = mirrorDataDir(),
): Promise<T | null> {
  const open = await sqliteOpener();
  return withCatalog(open, dataDir, (catalog) =>
    catalog.transaction(() => {
      const generation = activeGeneration(catalog);
      if (!generation) return null;
      const snapshot = open(join(dataDir, 'generations', `${generation}.sqlite`), true);
      try {
        return read(
          snapshot,
          generation,
          () => sourceStatusRows(catalog),
          () => {
            const publication = catalog
              .prepare<{ published_at: string }>('SELECT published_at FROM generations WHERE id=?')
              .get(generation);
            if (!publication)
              throw new Error('Active mirror generation has no publication record.');
            return publication.published_at;
          },
        );
      } finally {
        snapshot.close();
      }
    }),
  );
}

/** Return the latest catalog attempt with the provenance of the data actually being served. */
export async function readSourceStatus(
  dataDir = mirrorDataDir(),
): Promise<{ generation: string | null; sources: SourceStatus[] }> {
  const open = await sqliteOpener();
  return (
    withCatalog(open, dataDir, (db) =>
      db.transaction(() => ({
        generation: activeGeneration(db),
        sources: sourceStatusRows(db),
      })),
    ) ?? { generation: null, sources: [] }
  );
}

function withCatalog<T>(
  open: Awaited<ReturnType<typeof sqliteOpener>>,
  dataDir: string,
  read: (db: SqliteHandle) => T,
): T | null {
  let db: SqliteHandle;
  try {
    db = open(join(dataDir, 'catalog.sqlite'), true);
  } catch (error) {
    if (!existsSync(join(dataDir, 'catalog.sqlite'))) return null;
    throw error;
  }
  try {
    // A cold reader can briefly see the file before the first schema transaction commits.
    if (!db.prepare("SELECT name FROM sqlite_master WHERE name = 'active'").get()) return null;
    return read(db);
  } finally {
    db.close();
  }
}
