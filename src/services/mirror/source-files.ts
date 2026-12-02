/** @fileoverview Official download identities and verified content-addressed source copies. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import type { SourceId } from '../parliament/source-contract.js';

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

/** Fetch and consume a keyless source with one deadline, pacing and transient retries. */
export async function fetchSource<T>(
  url: string,
  signal: AbortSignal,
  consume: (res: Response, signal: AbortSignal) => Promise<T>,
  headers?: Headers,
): Promise<T> {
  const total = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]);
  for (let attempt = 0; ; attempt++) {
    total.throwIfAborted();
    const host = new URL(url).hostname;
    const now = Date.now();
    const startAt = Math.max(now, nextRequestAt.get(host) ?? now);
    nextRequestAt.set(host, startAt + 500);
    if (startAt > now) await setTimeout(startAt - now, undefined, { signal: total });
    const request = AbortSignal.any([total, AbortSignal.timeout(12 * 60 * 1000)]);
    try {
      const requestHeaders = new Headers(headers);
      requestHeaders.set(
        'User-Agent',
        'france-parliament-mcp-server/0.1 (+https://github.com/cyanheads/france-parliament-mcp-server)',
      );
      const response = await fetch(url, { signal: request, headers: requestHeaders });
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
        if (response.body && !response.body.locked) await response.body.cancel();
      }
    } catch (error) {
      total.throwIfAborted();
      const transient =
        error instanceof SourceHttpError
          ? transientStatuses.has(error.status)
          : error instanceof TypeError || request.aborted;
      if (!transient || attempt >= 2) throw error;
      const retryMs =
        error instanceof SourceHttpError && error.retryAtMs !== null
          ? Math.max(0, error.retryAtMs - Date.now())
          : 1000 * 2 ** attempt;
      if (retryMs > 10 * 60 * 1000) throw error;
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
        assemblyBuild(await response.text(), basename(url.pathname)),
      )
    : undefined;
  if (build && previous?.revision === build.revision) return previous;
  if (build && staged?.revision === build.revision) return staged;
  const headers = new Headers();
  if (build) url.searchParams.set('build', build.revision);
  else if (previous?.etag) headers.set('if-none-match', previous.etag);
  else if (previous?.lastModified) headers.set('if-modified-since', previous.lastModified);
  if (recheck) url.searchParams.set('verify', randomUUID());

  return fetchSource(
    url.href,
    signal,
    async (res, request) => {
      if (res.status === 304 && previous) return previous;
      if (!res.body || res.status !== 200)
        throw new Error(`Source returned no complete body for ${id}`);
      const etag = res.headers.get('etag');
      if (!build && etag && staged?.etag === etag) return staged;
      const temp = join(dir, `${randomUUID()}.part`);
      const md5 = createHash('md5');
      const sha256 = createHash('sha256');
      const length = Number(res.headers.get('content-length'));
      await requireSpace(dir, length + 32 * 1024 ** 2);
      try {
        await pipeline(
          Readable.fromWeb(res.body),
          new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              md5.update(chunk);
              sha256.update(chunk);
              callback(null, chunk);
            },
          }),
          createWriteStream(temp, { flags: 'wx' }),
          { signal: request },
        );
        if (!res.headers.get('content-encoding') && length && (await stat(temp)).size !== length)
          throw new Error(`Truncated download for ${id}`);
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
          revision:
            build?.revision ?? etag ?? (lastModified ? `${lastModified}/${digest}` : digest),
          publishedAt:
            build?.publishedAt ??
            (Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null),
          etag,
          lastModified,
          md5: build?.md5 ?? null,
        };
      } finally {
        await rm(temp, { force: true });
      }
    },
    headers,
  );
}
