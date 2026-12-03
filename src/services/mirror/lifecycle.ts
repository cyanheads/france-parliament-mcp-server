/**
 * @fileoverview Compiled mirror lifecycle commands and generation publication.
 * @module services/mirror/lifecycle
 */
import { randomUUID } from 'node:crypto';
import { constants, readdirSync, statSync, unlinkSync } from 'node:fs';
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@cyanheads/mcp-ts-core/config';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { openPromise } from 'yauzl';
import { hasAmendmentSearchIndexes } from '../parliament/schema.js';
import { mirrorDataDir, readSourceStatus, sourceStatusRows, withSnapshot } from './catalog.js';
import { buildGeneration, SourceImportError } from './generation.js';
import { collectPublications, publications } from './publication-feed.js';
import {
  type ArchiveSource,
  downloadSource,
  requireSpace,
  type SourceCopy,
  SourceHttpError,
  sources,
  verifySourceCopy,
} from './source-files.js';
import {
  openWriterCatalog,
  reclaimGenerations,
  recordAttempt,
  WriterBusy,
  type WriterCatalog,
  writeSourceStatus,
} from './writer-catalog.js';

export type MirrorCommand = 'mirror:init' | 'mirror:refresh' | 'mirror:verify' | 'mirror:top-up';

/** Importer dependency order within each chamber. */
const archiveSources = Object.keys(sources) as ArchiveSource[];

function reportError(error: unknown): string {
  if (error instanceof SourceHttpError) return `HTTP ${error.status}`;
  if (error instanceof SourceImportError) return 'Source could not be imported and validated';
  return 'Source could not be downloaded or verified';
}

async function fsync(path: string) {
  const fd = await open(path, 'r');
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

async function expandedBytes(
  file: string,
  source: ArchiveSource,
  signal: AbortSignal,
): Promise<number> {
  if (!sources[source].url.endsWith('.zip')) return (await stat(file)).size;
  const zip = await openPromise(file, {
    lazyEntries: true,
    autoClose: false,
    strictFileNames: true,
  });
  try {
    let bytes = 0;
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      bytes += entry.uncompressedSize;
      if (!Number.isSafeInteger(bytes))
        throw new Error('Archive expanded size exceeds safe integer range');
    }
    return bytes;
  } finally {
    zip.close();
  }
}

async function stageCopies(
  catalog: WriterCatalog,
  cached: Map<ArchiveSource, SourceCopy>,
  cache: string,
  signal: AbortSignal,
) {
  const selected = new Map<ArchiveSource, SourceCopy>();
  const failures = new Map<ArchiveSource, unknown>();
  const getStaged = catalog.db.prepare<Omit<SourceCopy, 'file'>>(
    'SELECT * FROM staged_copies WHERE id = ?',
  );
  const recordStaged = catalog.db.prepare(
    'INSERT OR REPLACE INTO staged_copies (id,sha256,revision,publishedAt,etag,lastModified,md5) VALUES (?,?,?,?,?,?,?)',
  );
  async function usable(copy: SourceCopy | undefined): Promise<SourceCopy | undefined> {
    if (!copy) return undefined;
    try {
      return await verifySourceCopy(copy, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error)) throw error;
      logger.warning(
        `Cached copy of ${copy.id} could not be verified and will be checked upstream`,
      );
      return undefined;
    }
  }
  async function download(ids: ArchiveSource[]) {
    for (const id of ids) {
      signal.throwIfAborted();
      const previous = cached.get(id);
      try {
        const row = getStaged.get(id);
        const candidate =
          row && row.sha256 !== previous?.sha256
            ? { ...row, file: join(cache, `${row.id}-${row.sha256}.source`) }
            : undefined;
        const prior = await usable(previous);
        const copy = await downloadSource(id, prior, cache, signal, await usable(candidate));
        if (previous?.publishedAt && copy.publishedAt && copy.publishedAt < previous.publishedAt)
          throw new Error('Source timestamp predates the published revision');
        selected.set(id, copy);
        catalog.fenced(() =>
          recordStaged.run(
            id,
            copy.sha256,
            copy.revision,
            copy.publishedAt,
            copy.etag,
            copy.lastModified,
            copy.md5,
          ),
        );
        recordAttempt(catalog, id, null);
      } catch (error) {
        signal.throwIfAborted();
        recordAttempt(catalog, id, reportError(error));
        failures.set(id, error);
        const prior = await usable(previous);
        if (prior) selected.set(id, prior);
      }
    }
  }
  const results = await Promise.allSettled([
    download(archiveSources.filter((id) => id.startsWith('an-'))),
    download(archiveSources.filter((id) => id.startsWith('sn-'))),
  ]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  for (const id of archiveSources) {
    if (!selected.has(id))
      throw new Error(`No verified source copy for ${id}`, { cause: failures.get(id) });
  }
  return selected;
}

function removeInterruptedArtifacts(
  catalog: WriterCatalog,
  generationDir: string,
  cacheDir: string,
) {
  const stale = Date.now() - 3 * 60 * 60 * 1000;
  catalog.fenced(() => {
    const known = new Set(
      catalog.db
        .prepare<{ id: string }>('SELECT id FROM generations')
        .all()
        .map(({ id }) => `${id}.sqlite`),
    );
    for (const [dir, pattern] of [
      [generationDir, /^\.?[0-9a-f-]{36}\.(?:sqlite|staging(?:-wal|-shm)?)$/],
      [cacheDir, /^[0-9a-f-]{36}\.part$/],
    ] as const) {
      for (const name of readdirSync(dir)) {
        if (!pattern.test(name) || known.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).mtimeMs < stale) unlinkSync(path);
      }
    }
  });
}

async function stageAndPromote(
  command: MirrorCommand,
  catalog: WriterCatalog,
  dir: string,
  signal: AbortSignal,
) {
  const oldGeneration = catalog.generation();
  if (!oldGeneration && command !== 'mirror:init') return;
  const cacheDir = join(dir, 'downloads');
  const generationDir = join(dir, 'generations');
  await Promise.all([
    mkdir(cacheDir, { recursive: true }),
    mkdir(generationDir, { recursive: true }),
  ]);
  removeInterruptedArtifacts(catalog, generationDir, cacheDir);
  const cached = new Map(
    catalog.db
      .prepare<Omit<SourceCopy, 'file'>>('SELECT * FROM source_copies')
      .all()
      .map((row) => [row.id, { ...row, file: join(cacheDir, `${row.id}-${row.sha256}.source`) }]),
  );
  const selected =
    command === 'mirror:top-up' ? cached : await stageCopies(catalog, cached, cacheDir, signal);
  const generation = randomUUID();
  const stage = join(generationDir, `.${generation}.staging`);
  const published = join(generationDir, `${generation}.sqlite`);
  const oldPath = oldGeneration && join(generationDir, `${oldGeneration}.sqlite`);
  let promoted = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const bulkBuild = selected.get('an-amendements')?.publishedAt;
      if (!bulkBuild)
        throw new Error('The Assemblée amendment archive has no validated build timestamp');
      if (command === 'mirror:top-up') await collectPublications(catalog, bulkBuild, signal);
      const overlay = publications(catalog.db, bulkBuild);
      const changed = [...selected.values()].some((copy) => {
        const prior = cached.get(copy.id);
        return !prior || prior.revision !== copy.revision || prior.sha256 !== copy.sha256;
      });
      const overlayOnly = Boolean(oldPath) && !changed;
      if (overlayOnly) {
        const hasUpdates = await withSnapshot((db) => {
          if (!hasAmendmentSearchIndexes(db)) return true;
          const get = db.prepare<{ revision: string; source_id: string }>(
            'SELECT revision,source_id FROM amendments WHERE key = ?',
          );
          return overlay.some((item) => {
            const existing = get.get(JSON.stringify(['assemblee', item.id]));
            return (
              existing?.source_id !== 'an-publication' || existing.revision < item.published_at
            );
          });
        }, dir);
        if (!hasUpdates) return;
      }
      const copies = overlayOnly
        ? []
        : archiveSources.flatMap((id) => {
            const copy = selected.get(id);
            return copy ? [copy] : [];
          });
      const report = sourceStatusRows(catalog.db);
      try {
        if (overlayOnly && oldPath) {
          await requireSpace(dir, 2 * (await stat(oldPath)).size);
          await copyFile(oldPath, stage, constants.COPYFILE_FICLONE);
        } else {
          let expanded = 0;
          for (const copy of copies) {
            try {
              expanded += await expandedBytes(copy.file, copy.id, signal);
            } catch (error) {
              signal.throwIfAborted();
              throw new SourceImportError(copy.id, error);
            }
          }
          // Staging rows, indexes and SQLite temporary tables may coexist with the expanded data.
          await requireSpace(dir, 3 * expanded);
        }
        await buildGeneration({
          path: stage,
          generation,
          signal,
          copies,
          publications: overlay,
          statuses: report,
          overlayOnly,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SourceImportError)) throw error;
        recordAttempt(catalog, error.sourceId, reportError(error));
        if (error.sourceId === 'an-publication') throw error;
        const previous = cached.get(error.sourceId);
        const candidate = selected.get(error.sourceId);
        if (
          !previous ||
          (previous.revision === candidate?.revision && previous.sha256 === candidate.sha256)
        )
          throw error;
        selected.set(error.sourceId, await verifySourceCopy(previous, signal));
        await removeStage(stage);
        continue;
      }
      await fsync(stage);
      await rename(stage, published);
      await fsync(generationDir);
      for (const copy of copies) await fsync(copy.file);
      if (copies.length) await fsync(cacheDir);
      signal.throwIfAborted();
      catalog.fenced(() => {
        catalog.db.exec('DELETE FROM staged_copies');
        const recordCopy = catalog.db.prepare(
          'INSERT OR REPLACE INTO source_copies (id,sha256,revision,publishedAt,etag,lastModified,md5) VALUES (?,?,?,?,?,?,?)',
        );
        for (const copy of selected.values())
          recordCopy.run(
            copy.id,
            copy.sha256,
            copy.revision,
            copy.publishedAt,
            copy.etag,
            copy.lastModified,
            copy.md5,
          );
        for (const status of report) writeSourceStatus(catalog.db, status);
        catalog.db
          .prepare(
            'DELETE FROM publication_queue WHERE published_at <= ? OR EXISTS (SELECT 1 FROM publication_queue newer WHERE newer.id = publication_queue.id AND newer.payload IS NOT NULL AND newer.published_at > publication_queue.published_at)',
          )
          .run(bulkBuild);
        catalog.db
          .prepare('INSERT INTO generations (id,published_at) VALUES (?,?)')
          .run(generation, new Date().toISOString());
        catalog.db.prepare('UPDATE active SET generation = ? WHERE id = 1').run(generation);
      });
      promoted = true;
      reclaimGenerations(catalog, dir);
      const retainedCopies = new Set([...selected.values()].map((copy) => copy.file));
      catalog.fenced(() => {
        for (const name of readdirSync(cacheDir)) {
          if (name.endsWith('.source') && !retainedCopies.has(join(cacheDir, name)))
            unlinkSync(join(cacheDir, name));
        }
      });
      logger.info(`Published mirror generation ${generation}`);
      return;
    }
  } finally {
    await removeStage(stage);
    if (!promoted) await rm(published, { force: true });
  }
}

async function removeStage(stage: string) {
  await Promise.all(
    [stage, `${stage}-wal`, `${stage}-shm`].map((path) => rm(path, { force: true })),
  );
}

/** Run an out-of-band mirror lifecycle command using the shared local mirror directory. */
export async function runMirrorCommand(
  command: MirrorCommand,
  signal: AbortSignal,
  dataDir = mirrorDataDir(),
): Promise<void> {
  await logger.initialize(config.logLevel, 'stdio');
  if (command === 'mirror:verify') {
    signal.throwIfAborted();
    const counts = await withSnapshot((db, generation) => {
      const integrity = db.prepare<{ integrity_check: string }>('PRAGMA integrity_check').all();
      if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok')
        throw new Error('Published SQLite integrity_check failed');
      const sources = db
        .prepare<{ source_id: string; revision: string | null }>(
          'SELECT source_id,revision FROM source_status',
        )
        .all();
      if (sources.length === 0) throw new Error('Published mirror has no source metadata');
      const coverage = db.prepare('SELECT * FROM coverage').all();
      return { generation, sources, coverage };
    }, dataDir);
    if (!counts) throw new Error('Mirror is empty. Run mirror:init first.');
    logger.info(`Verified published mirror ${JSON.stringify(counts)}`);
    return;
  }
  if (command !== 'mirror:init' && !(await readSourceStatus(dataDir)).generation) {
    logger.info('Mirror is empty. Run mirror:init first.');
    return;
  }
  let catalog: WriterCatalog;
  try {
    catalog = await openWriterCatalog(dataDir);
  } catch (error) {
    if (error instanceof WriterBusy) {
      logger.info('Mirror writer is already running');
      return;
    }
    throw error;
  }
  const leaseLost = new AbortController();
  const renew = setInterval(() => {
    try {
      catalog.fenced(() => undefined);
    } catch (error) {
      leaseLost.abort(error);
    }
  }, 60_000).unref();
  try {
    await stageAndPromote(
      command,
      catalog,
      dataDir,
      AbortSignal.any([signal, leaseLost.signal, AbortSignal.timeout(3 * 60 * 60 * 1000)]),
    );
  } finally {
    clearInterval(renew);
    catalog.close();
  }
}
