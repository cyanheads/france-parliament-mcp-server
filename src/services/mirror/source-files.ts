/**
 * @fileoverview Official download identities and verified content-addressed source copies.
 * @module services/mirror/source-files
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import type { SourceId } from '../parliament/source-contract.js';
import { readSourceText } from '../parliament/source-text.js';

const assembly = 'https://data.assemblee-nationale.fr';
const senate = 'https://data.senat.fr';
export const publicationBase = 'https://www.assemblee-nationale.fr/dyn/opendata/';
const assemblyFiles = `${assembly}/static/openData/repository/17/`;
const senators = `${senate}/data/senateurs/`;
const senatorDataset = `${senate}/senateurs/`;

/** Archive order is importer dependency order within each chamber. */
export const sources = {
  'an-amo20': {
    producer: 'Assemblée nationale',
    dataset: `${assembly}/acteurs/deputes-senateurs-ministres-de-la-legislature`,
    url: `${assemblyFiles}amo/deputes_senateurs_ministres_legislature/AMO20_dep_sen_min_tous_mandats_et_organes.json.zip`,
  },
  'an-dossiers': {
    producer: 'Assemblée nationale',
    dataset: `${assembly}/travaux-parlementaires/dossiers-legislatifs`,
    url: `${assemblyFiles}loi/dossiers_legislatifs/Dossiers_Legislatifs.json.zip`,
  },
  'an-scrutins': {
    producer: 'Assemblée nationale',
    dataset: `${assembly}/travaux-parlementaires/votes`,
    url: `${assemblyFiles}loi/scrutins/Scrutins.json.zip`,
  },
  'an-amendements': {
    producer: 'Assemblée nationale',
    dataset: `${assembly}/travaux-parlementaires/amendements/tous-les-amendements`,
    url: `${assemblyFiles}loi/amendements_div_legis/Amendements.json.zip`,
  },
  'sn-general': {
    producer: 'Sénat',
    dataset: senatorDataset,
    url: `${senators}ODSEN_GENERAL.json`,
  },
  'sn-histogroupes': {
    producer: 'Sénat',
    dataset: senatorDataset,
    url: `${senators}ODSEN_HISTOGROUPES.json`,
  },
  'sn-coms': { producer: 'Sénat', dataset: senatorDataset, url: `${senators}ODSEN_COMS.json` },
  'sn-elusen': { producer: 'Sénat', dataset: senatorDataset, url: `${senators}ODSEN_ELUSEN.json` },
  'sn-dosleg': {
    producer: 'Sénat',
    dataset: `${senate}/dosleg/`,
    url: `${senate}/data/dosleg/dosleg.zip`,
  },
  'sn-ameli': {
    producer: 'Sénat',
    dataset: `${senate}/ameli/`,
    url: `${senate}/data/ameli/ameli.zip`,
  },
} satisfies Record<
  Exclude<SourceId, 'an-publication'>,
  { producer: string; dataset: string; url: string }
>;

export type ArchiveSource = keyof typeof sources;

export interface SourceCopy {
  readonly etag: string | null;
  readonly file: string;
  readonly id: ArchiveSource;
  readonly lastModified: string | null;
  readonly md5: string | null;
  readonly publishedAt: string | null;
  readonly revision: string;
  readonly sha256: string;
}

export class SourceHttpError extends Error {
  readonly status: number;
  readonly retryAtMs: number | null;
  constructor(status: number, retryAtMs: number | null) {
    super(`Source returned HTTP ${status}`);
    this.status = status;
    this.retryAtMs = retryAtMs;
  }
}

const nextRequestAt = new Map<string, number>();
const transientStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const officialOrigins = new Set([
  assembly,
  senate,
  new URL(publicationBase).origin,
  'https://www.senat.fr',
]);
const maxRedirects = 5;
const downloadReserveBytes = 32 * 1024 ** 2;
const spaceCheckIntervalBytes = 8 * 1024 ** 2;
const rangeChunkBytes = 256 * 1024;
const maxArchiveRanges = 4096;
const rangeResumeDelayMs = 1000;
const rangeStallBudgetMs = 3 * 60_000;
const maxRangeRetryDelayMs = 60_000;

class IncompleteArchiveBody extends Error {}
class EmptyArchiveRange extends Error {}

function isIncompleteArchiveTransport(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  const cause = error.cause;
  return (
    ('code' in error && error.code === 'ECONNRESET') ||
    (cause instanceof Error &&
      'code' in cause &&
      (cause.code === 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH' || cause.code === 'UND_ERR_SOCKET'))
  );
}

function officialUrl(value: string, base?: URL): URL {
  const url = URL.parse(value, base);
  if (!url || !officialOrigins.has(url.origin) || url.username || url.password)
    throw new Error('Source URL is outside the official HTTPS origins');
  return url;
}

async function paceRequest(host: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const now = Date.now();
  const startAt = Math.max(now, nextRequestAt.get(host) ?? now);
  nextRequestAt.set(host, startAt + 500);
  if (startAt > now) await setTimeout(startAt - now, undefined, { signal });
}

/** Read a complete decoded HTTP 200 source body within its memory budget. */
export function readSourceResponse(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<string> {
  if (!response.body || response.status !== 200)
    throw new Error(`Source returned no complete body for ${label}`);
  return readSourceText(Readable.fromWeb(response.body), maxBytes, label);
}

/** Fetch and consume a keyless source with one deadline, pacing and transient retries. */
export async function fetchSource<T>(
  url: string,
  signal: AbortSignal,
  consume: (res: Response, signal: AbortSignal) => Promise<T>,
  headers?: Headers,
): Promise<T> {
  const total = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]);
  let attemptUrl = officialUrl(url);
  const requestHeaders = new Headers(headers);
  requestHeaders.set(
    'User-Agent',
    'france-parliament-mcp-server/0.1 (+https://github.com/cyanheads/france-parliament-mcp-server)',
  );
  for (let attempt = 0; ; attempt++) {
    const request = AbortSignal.any([total, AbortSignal.timeout(12 * 60 * 1000)]);
    let current = attemptUrl;
    try {
      let response: Response;
      for (let hop = 0; ; hop++) {
        await paceRequest(current.hostname, request);
        response = await fetch(current.href, {
          signal: request,
          headers: requestHeaders,
          redirect: 'manual',
        });
        if (!redirectStatuses.has(response.status)) break;
        await response.body?.cancel();
        if (hop === maxRedirects) throw new Error('Source exceeded the redirect limit');
        const location = response.headers.get('location');
        if (!location) throw new Error('Source redirect has no destination');
        current = officialUrl(location, current);
      }
      if (!response.ok && response.status !== 304) {
        const retryAfter = response.headers.get('retry-after');
        const retryAt =
          retryAfter && /^\d+$/.test(retryAfter)
            ? Date.now() + Number(retryAfter) * 1000
            : Date.parse(retryAfter ?? '');
        await response.body?.cancel();
        throw new SourceHttpError(response.status, Number.isFinite(retryAt) ? retryAt : null);
      }
      try {
        return await consume(response, request);
      } finally {
        if (response.body && !response.bodyUsed && !response.body.locked)
          await response.body.cancel();
      }
    } catch (error) {
      total.throwIfAborted();
      const incompleteArchive = error instanceof IncompleteArchiveBody;
      const transient =
        error instanceof SourceHttpError
          ? transientStatuses.has(error.status)
          : incompleteArchive || error instanceof TypeError || request.aborted;
      if (!transient || attempt >= 2) throw error;
      const retryMs =
        error instanceof SourceHttpError && error.retryAtMs !== null
          ? Math.max(0, error.retryAtMs - Date.now())
          : 1000 * 2 ** attempt;
      if (retryMs > 10 * 60 * 1000) throw error;
      if (incompleteArchive) {
        // The build and checksum still apply. Bypass any cached partial copy of the archive.
        attemptUrl = new URL(attemptUrl);
        attemptUrl.searchParams.set('verify', randomUUID());
      }
      const host = current.hostname;
      nextRequestAt.set(host, Math.max(nextRequestAt.get(host) ?? 0, Date.now() + retryMs));
    }
  }
}

const parisClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Normalize a Europe/Paris wall-clock timestamp, checking that it exists on the calendar. */
export function parisTimestamp(value: string): string {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d+)?$/.exec(value);
  if (!match) throw new Error('Unrecognized Assemblée publication timestamp');
  const wall = `${match[1]}T${match[2]}`;
  const time = Date.parse(`${wall}${match[3] ?? ''}Z`);
  for (const offsetHours of [1, 2]) {
    const candidate = new Date(time - offsetHours * 3600000);
    if (!Number.isFinite(candidate.getTime())) break;
    const local = Object.fromEntries(
      parisClock.formatToParts(candidate).map(({ type, value: part }) => [type, part]),
    );
    if (
      `${local.year}-${local.month}-${local.day}T${local.hour}:${local.minute}:${local.second}` ===
      wall
    )
      return candidate.toISOString();
  }
  throw new Error('Invalid Assemblée publication timestamp');
}

function assemblyBuild(html: string, archive: string) {
  for (const modal of html.split('<h4>MD5</h4>').slice(1)) {
    const body = modal.split('</table>')[0] ?? '';
    const identifier = /<code>identifier<\/code>\s*<\/td>\s*<td>([^<]+)<\/td>/
      .exec(body)?.[1]
      ?.trim();
    if (identifier !== archive) continue;
    const md5 = /^\s*<p>\s*([\da-f]{1,32})\s*<\/p>/i
      .exec(body)?.[1]
      ?.toLowerCase()
      .padStart(32, '0');
    const built = /<code>date<\/code>\s*<\/td>\s*<td>([^<]+)<\/td>/.exec(body)?.[1]?.trim();
    if (md5 && built)
      return { md5, publishedAt: parisTimestamp(built), revision: `${built}/${md5}` };
  }
  throw new Error(`Build metadata missing for ${archive}`);
}

/** Require space for outstanding work without counting already allocated active bytes twice. */
export async function requireSpace(path: string, bytes: number): Promise<void> {
  const fs = await statfs(path);
  const available = fs.bsize * fs.bavail;
  if (available < bytes)
    throw new Error(`Mirror needs ${bytes} free bytes but only ${available} are available`);
}

/** Verify that a prior cache copy still matches the bytes that passed publication. */
export async function verifySourceCopy(copy: SourceCopy, signal: AbortSignal): Promise<SourceCopy> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(copy.file, { signal })) hash.update(chunk);
  if (hash.digest('hex') !== copy.sha256)
    throw new Error(`Cached source failed verification for ${copy.id}`);
  return copy;
}

/** Reuse a verified prior copy on an unchanged upstream identity, or stage new bytes. */
export async function downloadSource(
  id: ArchiveSource,
  previous: SourceCopy | undefined,
  dir: string,
  signal: AbortSignal,
  staged: SourceCopy | undefined,
): Promise<SourceCopy> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]);
  try {
    return await downloadRevision(id, previous, dir, deadline, staged, false);
  } catch (error) {
    if (!(error instanceof ChecksumMismatch)) throw error;
    return downloadRevision(id, previous, dir, deadline, staged, true);
  }
}

class ChecksumMismatch extends Error {}

interface RangeIdentity {
  etag: string;
  totalBytes: number;
}

function fetchArchiveRange(url: URL, signal: AbortSignal, start: number, expected?: RangeIdentity) {
  const nextBoundary = start - (start % rangeChunkBytes) + rangeChunkBytes;
  const lastByte = Math.min(nextBoundary, expected?.totalBytes ?? Infinity) - 1;
  const headers = new Headers({
    range: `bytes=${start}-${lastByte}`,
    'accept-encoding': 'identity',
  });
  if (expected) headers.set('if-match', expected.etag);
  return fetchSource(
    url.href,
    signal,
    async (response, request) => {
      const contentEncoding = response.headers.get('content-encoding');
      if (
        response.status !== 206 ||
        !response.body ||
        (contentEncoding && contentEncoding !== 'identity')
      )
        throw new Error('Archive server did not return a complete byte range');
      const etag = response.headers.get('etag');
      if (!etag || !/^"[^"]*"$/.test(etag) || (expected && etag !== expected.etag))
        throw new Error('Archive identity changed during ranged download or has no strong ETag');
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
      const totalBytes = Number(range?.[3]);
      const end = Math.min(lastByte, totalBytes - 1);
      if (
        !Number.isSafeInteger(totalBytes) ||
        totalBytes > rangeChunkBytes * maxArchiveRanges ||
        (expected && totalBytes !== expected.totalBytes) ||
        !range ||
        Number(range[1]) !== start ||
        Number(range[2]) !== end ||
        end < start
      ) {
        throw new Error('Invalid archive Content-Range');
      }
      const sizeBytes = end - start + 1;
      const chunks: Uint8Array[] = [];
      let received = 0;
      try {
        for await (const chunk of response.body) {
          received += chunk.byteLength;
          if (received > sizeBytes)
            throw new Error(`Archive byte range exceeds ${sizeBytes} bytes`);
          chunks.push(chunk);
        }
      } catch (error) {
        request.throwIfAborted();
        if (!isIncompleteArchiveTransport(error)) throw error;
        if (received === 0)
          throw new EmptyArchiveRange('Truncated archive byte range', { cause: error });
      }
      request.throwIfAborted();
      if (received === 0) throw new EmptyArchiveRange('Truncated archive byte range');
      return {
        etag,
        totalBytes,
        lastModified: response.headers.get('last-modified'),
        bytes: Buffer.concat(chunks, received),
        short: received < sizeBytes,
      };
    },
    headers,
  );
}

async function readArchiveRange(
  url: URL,
  signal: AbortSignal,
  start: number,
  expected?: RangeIdentity,
) {
  let requestUrl = url;
  let requestSignal = signal;
  let stallDeadlineMs: number | undefined;
  let delayMs = rangeResumeDelayMs;
  for (;;) {
    try {
      return await fetchArchiveRange(requestUrl, requestSignal, start, expected);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof EmptyArchiveRange)) throw error;
      if (stallDeadlineMs === undefined) {
        stallDeadlineMs = Date.now() + rangeStallBudgetMs;
        requestSignal = AbortSignal.any([signal, AbortSignal.timeout(rangeStallBudgetMs)]);
      }
      if (Date.now() + delayMs >= stallDeadlineMs) throw error;
      try {
        await setTimeout(delayMs, undefined, { signal: requestSignal });
      } finally {
        signal.throwIfAborted();
      }
      requestUrl = new URL(url);
      requestUrl.searchParams.set('verify', randomUUID());
      delayMs = Math.min(2 * delayMs, maxRangeRetryDelayMs);
    }
  }
}

async function fetchRangedArchive(url: URL, signal: AbortSignal): Promise<Response> {
  const rangeUrl = new URL(url);
  rangeUrl.searchParams.set('verify', randomUUID());
  const first = await readArchiveRange(rangeUrl, signal, 0);
  async function* chunks() {
    let start = 0;
    let range = first;
    while (true) {
      yield range.bytes;
      start += range.bytes.length;
      if (start === first.totalBytes) return;
      if (range.short) {
        await setTimeout(rangeResumeDelayMs, undefined, { signal });
        rangeUrl.searchParams.set('verify', randomUUID());
      }
      range = await readArchiveRange(rangeUrl, signal, start, first);
    }
  }
  const headers = new Headers({ etag: first.etag, 'content-length': String(first.totalBytes) });
  if (first.lastModified) headers.set('last-modified', first.lastModified);
  return new Response(ReadableStream.from(chunks()), { headers });
}

async function downloadRevision(
  id: ArchiveSource,
  previous: SourceCopy | undefined,
  dir: string,
  signal: AbortSignal,
  staged: SourceCopy | undefined,
  recheck: boolean,
): Promise<SourceCopy> {
  const source = sources[id];
  const url = new URL(source.url);
  const metadataUrl = new URL(source.dataset);
  metadataUrl.searchParams.set('metadata', randomUUID());
  const build = id.startsWith('an-')
    ? await fetchSource(metadataUrl.href, signal, async (response) =>
        assemblyBuild(
          await readSourceResponse(response, 8 * 1024 ** 2, 'Assemblée build metadata'),
          basename(url.pathname),
        ),
      )
    : undefined;
  if (build && previous?.revision === build.revision) return previous;
  if (build && staged?.revision === build.revision) return staged;
  const headers = new Headers();
  if (build) url.searchParams.set('build', build.revision);
  else if (previous?.etag) headers.set('if-none-match', previous.etag);
  else if (previous?.lastModified) headers.set('if-modified-since', previous.lastModified);
  if (recheck) url.searchParams.set('verify', randomUUID());

  async function consumeArchive(res: Response, request: AbortSignal): Promise<SourceCopy> {
    if (res.status === 304 && previous) return previous;
    if (!res.body || res.status !== 200)
      throw new Error(`Source returned no complete body for ${id}`);
    const etag = res.headers.get('etag');
    if (!build && etag && staged?.etag === etag) return staged;
    const temp = join(dir, `${randomUUID()}.part`);
    const md5 = createHash('md5');
    const sha256 = createHash('sha256');
    const declaredLength = res.headers.get('content-length');
    const length =
      !res.headers.get('content-encoding') && declaredLength !== null
        ? Number(declaredLength)
        : null;
    if (length !== null && (!/^\d+$/.test(declaredLength ?? '') || !Number.isSafeInteger(length)))
      throw new Error(`Invalid download length for ${id}`);
    await requireSpace(dir, (length ?? 0) + downloadReserveBytes);
    let checkedBytes = length ?? 0;
    let writtenBytes = 0;
    try {
      // Create the staging file before consuming a body that can fail immediately.
      await using stagingFile = await open(temp, 'wx');
      await pipeline(
        Readable.fromWeb(res.body),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            writtenBytes += chunk.byteLength;
            if (length !== null && writtenBytes > length)
              throw new Error(`Download exceeded declared length for ${id}`);
            if (writtenBytes > checkedBytes) {
              const budget = Math.max(chunk.byteLength, spaceCheckIntervalBytes);
              await requireSpace(dir, downloadReserveBytes + budget);
              checkedBytes = writtenBytes - chunk.byteLength + budget;
            }
            md5.update(chunk);
            sha256.update(chunk);
            yield chunk;
          }
        },
        stagingFile.createWriteStream(),
        { signal: request },
      );
      if (length !== null && writtenBytes !== length) {
        if (build) throw new IncompleteArchiveBody(`Truncated download for ${id}`);
        throw new Error(`Truncated download for ${id}`);
      }
      if (length === null) await requireSpace(dir, downloadReserveBytes);
      if (build && md5.digest('hex') !== build.md5)
        throw new ChecksumMismatch(`Published MD5 mismatch for ${id}`);
      const digest = sha256.digest('hex');
      const file = join(dir, `${id}-${digest}.source`);
      await rename(temp, file);
      const lastModified = res.headers.get('last-modified');
      const timestamp = Date.parse(lastModified ?? '');
      return {
        id,
        file,
        sha256: digest,
        revision: build?.revision ?? etag ?? (lastModified ? `${lastModified}/${digest}` : digest),
        publishedAt:
          build?.publishedAt ??
          (Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null),
        etag,
        lastModified,
        md5: build?.md5 ?? null,
      };
    } catch (error) {
      request.throwIfAborted();
      if (build && isIncompleteArchiveTransport(error))
        throw new IncompleteArchiveBody(`Truncated download for ${id}`, { cause: error });
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }
  try {
    return await fetchSource(url.href, signal, consumeArchive, headers);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof IncompleteArchiveBody)) throw error;
    return consumeArchive(await fetchRangedArchive(url, signal), signal);
  }
}
