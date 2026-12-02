/**
 * @fileoverview Assemblée publication queue and shared live amendment fetch.
 * @module services/mirror/publication-feed
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { normalizeAssembleeAmendment } from '../assemblee/normalize-assemblee-amendment.js';
import { MAX_ASSEMBLEE_RECORD_BYTES } from '../parliament/source-text.js';
import {
  fetchSource,
  parisTimestamp,
  publicationBase,
  readSourceResponse,
  SourceHttpError,
} from './source-files.js';
import { recordAttempt, type WriterCatalog } from './writer-catalog.js';

export interface Publication {
  id: string;
  payload: string;
  published_at: string;
}

const amnr = /^AMANR\d+[A-Z0-9]+$/;
const publicationOrigin = new URL(publicationBase).origin;

/** Fetch a standalone amendment without treating transient HTTP failures as missing records. */
export function readLiveAmendment(
  id: string,
  signal: AbortSignal,
  revision?: string,
): Promise<{ amendment: unknown; lastModified: string | null; publishedAt: string | null }> {
  if (!amnr.test(id)) throw new Error('Invalid Assemblée amendment UID');
  const url = new URL(`${id}.json`, publicationBase);
  if (revision) url.searchParams.set('publication', revision);
  return fetchSource(url.href, signal, async (response) => {
    const lastModified = response.headers.get('last-modified');
    const date = Date.parse(lastModified ?? '');
    const amendment: unknown = JSON.parse(
      await readSourceResponse(response, MAX_ASSEMBLEE_RECORD_BYTES, 'Live amendment'),
    );
    return {
      amendment,
      lastModified,
      publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
    };
  });
}

function discover(text: string): { id: string; published_at: string }[] {
  const items: { id: string; published_at: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const [stamp, url] = line.split(';');
    if (!stamp || !url) throw new Error('Malformed Assemblée publication list');
    const parsed = new URL(url);
    const id = /^\/dyn\/opendata\/(AMANR[A-Z0-9]+)\.xml$/.exec(parsed.pathname)?.[1];
    if (parsed.origin !== publicationOrigin || !id || !amnr.test(id)) continue;
    items.push({ id, published_at: parisTimestamp(stamp) });
  }
  return items;
}

/** Store discovery and completed fetches in the durable queue before snapshot publication. */
export async function collectPublications(
  catalog: WriterCatalog,
  bulkBuild: string,
  signal: AbortSignal,
): Promise<void> {
  const discoverySignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const discovery = await Promise.allSettled(
    ['publication_j.csv', 'publication_j-1.csv'].map((name) =>
      fetchSource(`${publicationBase}list-publication/${name}`, discoverySignal, async (res) =>
        discover(await readSourceResponse(res, 32 * 1024 ** 2, 'Assemblée publication list')),
      ),
    ),
  );
  signal.throwIfAborted();
  catalog.fenced(() => {
    const insert = catalog.db.prepare(
      'INSERT OR IGNORE INTO publication_queue (id,published_at) VALUES (?,?)',
    );
    for (const result of discovery)
      if (result.status === 'fulfilled') {
        for (const item of result.value)
          if (item.published_at > bulkBuild) insert.run(item.id, item.published_at);
      }
  });
  const latest = `NOT EXISTS (SELECT 1 FROM publication_queue newer WHERE newer.id = q.id AND newer.published_at > q.published_at)`;
  const pending = catalog.db
    .prepare<Omit<Publication, 'payload'>>(`SELECT id, published_at FROM publication_queue q
    WHERE payload IS NULL AND published_at > ? AND (retry_at IS NULL OR retry_at <= ?) AND ${latest}
    ORDER BY published_at, id`)
    .all(bulkBuild, new Date().toISOString());
  const deadline = Date.now() + 15 * 60_000;
  for (const item of pending) {
    signal.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, 30_000))]);
    try {
      const { amendment, publishedAt } = await readLiveAmendment(
        item.id,
        fetchSignal,
        item.published_at,
      );
      if (publishedAt && publishedAt < item.published_at)
        throw new Error('Live source response predates the queued publication');
      const [batch] = normalizeAssembleeAmendment(
        amendment,
        { sourceId: 'an-publication', revision: item.published_at },
        {},
      );
      if (batch?.table !== 'amendments' || batch.rows[0]?.id !== item.id)
        throw new Error('Live amendment did not match the queued UID');
      catalog.fenced(() =>
        catalog.db
          .prepare(
            'UPDATE publication_queue SET payload = ?, retry_at = NULL, last_error = NULL WHERE id = ? AND published_at = ?',
          )
          .run(JSON.stringify(amendment), item.id, item.published_at),
      );
    } catch (error) {
      signal.throwIfAborted();
      const retryAt = error instanceof SourceHttpError ? error.retryAtMs : null;
      const retry = new Date(Math.max(Date.now() + 15 * 60 * 1000, retryAt ?? 0)).toISOString();
      const reason =
        error instanceof SourceHttpError
          ? `HTTP ${error.status}`
          : 'Amendment could not be fetched or validated';
      catalog.fenced(() =>
        catalog.db
          .prepare(
            'UPDATE publication_queue SET retry_at = ?, last_error = ? WHERE id = ? AND published_at = ?',
          )
          .run(retry, reason, item.id, item.published_at),
      );
    }
  }
  const count = catalog.db
    .prepare<{ total: number; failed: number }>(
      `SELECT count(*) AS total, count(last_error) AS failed FROM publication_queue q WHERE payload IS NULL AND published_at > ? AND ${latest}`,
    )
    .get(bulkBuild);
  catalog.fenced(() =>
    catalog.db
      .prepare("UPDATE source_status SET pending = ? WHERE source_id = 'an-publication'")
      .run(count?.total ?? 0),
  );
  recordAttempt(
    catalog,
    'an-publication',
    discovery.some((result) => result.status === 'rejected')
      ? 'One or more publication lists could not be fetched or validated'
      : count?.failed
        ? `${count.failed} amendment revisions await retry`
        : null,
  );
}

/** Read the latest fetched revision for each UID, even if a newer revision is pending. */
export function publications(db: SqliteHandle, bulkBuild: string): Publication[] {
  return db
    .prepare<Publication>(`SELECT id,published_at,payload FROM publication_queue q WHERE payload IS NOT NULL AND published_at > ?
    AND NOT EXISTS (SELECT 1 FROM publication_queue newer WHERE newer.id = q.id AND newer.payload IS NOT NULL AND newer.published_at > q.published_at)
    ORDER BY published_at,id`)
    .all(bulkBuild);
}
