/** @fileoverview Verify download identity against fresh Assemblée build metadata. */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { readLiveAmendment } from '../../src/services/mirror/publication-feed.js';
import { downloadSource, fetchSource, sources } from '../../src/services/mirror/source-files.js';
import { jsonArchive } from './archive-fixture.js';

vi.mock('node:fs/promises', { spy: true });
vi.mock('node:timers/promises', { spy: true });

it('validates every redirect before issuing the next request', async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.redirect !== 'manual') return new Response('unvalidated response');
    return new Response(null, { status: 302, headers: { location: 'http://www.senat.fr/' } });
  });
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(
      fetchSource(sources['sn-general'].url, AbortSignal.timeout(5000), (response) =>
        response.text(),
      ),
    ).rejects.toThrow('outside the official HTTPS origins');
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('follows relative and official cross-origin redirects until the hop limit', async () => {
  const source = sources['sn-general'].url;
  const fetch = vi.fn(async (url: string) => {
    if (url === source) return new Response(null, { status: 302, headers: { location: './next' } });
    if (url === new URL('./next', source).href)
      return new Response(null, {
        status: 307,
        headers: { location: 'https://www.senat.fr/export' },
      });
    if (url === 'https://www.senat.fr/export') return new Response('complete');
    return new Response(null, { status: 302, headers: { location: '/loop' } });
  });
  vi.stubGlobal('fetch', fetch);
  try {
    const read = (response: Response) => response.text();
    await expect(fetchSource(source, AbortSignal.timeout(5000), read)).resolves.toBe('complete');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      source,
      new URL('./next', source).href,
      'https://www.senat.fr/export',
    ]);
    fetch.mockClear();
    await expect(
      fetchSource('https://www.senat.fr/loop', AbortSignal.timeout(5000), read),
    ).rejects.toThrow('exceeded the redirect limit');
    expect(fetch).toHaveBeenCalledTimes(6);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('rejects oversized decoded live JSON despite a small encoded length', async () => {
  const fixture = JSON.stringify({ text: 'é'.repeat(4 * 1024 ** 2) });
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(fixture, {
        headers: { 'content-encoding': 'gzip', 'content-length': '50' },
      }),
  );
  try {
    await expect(
      readLiveAmendment('AMANR5L17V3', AbortSignal.timeout(5000)).then(
        ({ lastModified }) => lastModified,
      ),
    ).rejects.toThrow('exceeds 8388608 bytes');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('stops and removes an unknown-length download when free space drops', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-disk-reserve-'));
  const fs = await statfs(dir);
  vi.mocked(statfs)
    .mockResolvedValueOnce({ ...fs, bsize: 1024 ** 2, bavail: 64 })
    .mockResolvedValueOnce({ ...fs, bsize: 1024 ** 2, bavail: 64 })
    .mockResolvedValue({ ...fs, bsize: 1024 ** 2, bavail: 32 });
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(5 * 1024 ** 2));
            controller.enqueue(new Uint8Array(5 * 1024 ** 2));
            controller.close();
          },
        }),
      ),
  );
  try {
    await expect(
      downloadSource('sn-ameli', undefined, dir, AbortSignal.timeout(5000), undefined),
    ).rejects.toThrow('free bytes');
    expect(await readdir(dir)).toEqual([]);
  } finally {
    vi.mocked(statfs).mockRestore();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});

it('rechecks a changed build identity if the publisher replaces the archive during download', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-republished-'));
  const source = sources['an-scrutins'];
  const bytes = jsonArchive({ 'json/vote.json': { scrutin: { uid: 'VTANR5L17V3' } } });
  const digest = createHash('md5').update(bytes).digest('hex');
  let pages = 0;
  vi.stubGlobal('fetch', async (request: string) => {
    const url = new URL(request);
    if (url.pathname === new URL(source.dataset).pathname) {
      const advertised = ++pages === 1 ? '44263a27f91968d6945d5085e762dab9' : digest;
      return new Response(
        `<h4>MD5</h4><p>${advertised}</p><table><tr><td><code>identifier</code></td><td>Scrutins.json.zip</td></tr><tr><td><code>date</code></td><td>2026-10-04 10:00:00</td></tr></table>`,
      );
    }
    return new Response(Uint8Array.from(bytes));
  });
  try {
    const copy = await downloadSource(
      'an-scrutins',
      undefined,
      dir,
      new AbortController().signal,
      undefined,
    );
    expect(pages).toBe(2);
    expect(copy.md5).toBe(digest);
    expect(await readFile(copy.file)).toEqual(bytes);
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});

it('checks the archive checksum against uncached build metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-download-'));
  const source = sources['an-scrutins'];
  const fresh = jsonArchive({ 'json/VTANR5L17V1.json': { scrutin: { uid: 'VTANR5L17V1' } } });
  const previous = jsonArchive({ 'json/VTANR5L17V2.json': { scrutin: { uid: 'VTANR5L17V2' } } });
  const freshHash = createHash('md5').update(fresh).digest('hex');
  vi.stubGlobal('fetch', async (request: string) => {
    const url = new URL(request);
    const path = `${url.origin}${url.pathname}`;
    if (path === source.dataset) {
      const md5 = url.search ? freshHash : createHash('md5').update(previous).digest('hex');
      const built = url.search ? '2026-10-04 10:00:00' : '2026-10-04 09:00:00';
      return new Response(
        `<h4>MD5</h4><p>${md5}</p><table><tr><td><code>identifier</code></td><td>${basename(source.url)}</td></tr><tr><td><code>date</code></td><td>${built}</td></tr></table>`,
      );
    }
    if (path === source.url) return new Response(Uint8Array.from(fresh));
    throw Error(`Unexpected fixture URL ${request}`);
  });
  try {
    const copy = await downloadSource(
      'an-scrutins',
      undefined,
      dir,
      new AbortController().signal,
      undefined,
    );
    expect(copy.md5).toBe(freshHash);
    expect(copy.publishedAt).toBe('2026-10-04T08:00:00.000Z');
    expect(await readFile(copy.file)).toEqual(fresh);
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['transport mismatch', 'socket reset', 'short EOF'])(
  'bypasses a cached incomplete Assemblée archive after %s',
  async (failure) => {
    const dir = await mkdtemp(join(tmpdir(), 'frparl-incomplete-'));
    const source = sources['an-scrutins'];
    const bytes = Uint8Array.from(
      jsonArchive({ 'json/VTANR5L17V1.json': { scrutin: { uid: 'VTANR5L17V1' } } }),
    );
    const md5 = createHash('md5').update(bytes).digest('hex');
    const archiveUrls: URL[] = [];
    let metadataRequests = 0;
    vi.stubGlobal('fetch', async (request: string) => {
      const url = new URL(request);
      if (url.pathname === new URL(source.dataset).pathname) {
        metadataRequests++;
        return new Response(
          `<h4>MD5</h4><p>${md5}</p><table><tr><td><code>identifier</code></td><td>Scrutins.json.zip</td></tr><tr><td><code>date</code></td><td>2026-10-04 10:00:00</td></tr></table>`,
        );
      }
      const cached = archiveUrls.length === 0 || url.href === archiveUrls[0]?.href;
      archiveUrls.push(url);
      const headers = { 'content-length': String(bytes.length) };
      if (!cached) return new Response(bytes, { headers });
      let sent = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(bytes.subarray(0, 25));
            } else if (failure === 'transport mismatch') {
              controller.error(
                new TypeError('terminated', {
                  cause: Object.assign(new Error('Response body length mismatch'), {
                    code: 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
                  }),
                }),
              );
            } else if (failure === 'socket reset') {
              controller.error(
                Object.assign(new TypeError('Socket closed during archive transfer'), {
                  code: 'ECONNRESET',
                }),
              );
            } else {
              controller.close();
            }
          },
        }),
        { headers },
      );
    });
    try {
      const copy = await downloadSource(
        'an-scrutins',
        undefined,
        dir,
        AbortSignal.timeout(5000),
        undefined,
      );
      expect(metadataRequests).toBe(1);
      expect(archiveUrls).toHaveLength(2);
      expect(archiveUrls[0]?.href).not.toBe(archiveUrls[1]?.href);
      expect(archiveUrls.map((url) => url.searchParams.get('build'))).toEqual([
        copy.revision,
        copy.revision,
      ]);
      expect(copy.md5).toBe(md5);
      expect(await readFile(copy.file)).toEqual(Buffer.from(bytes));
      expect(await readdir(dir)).toEqual([basename(copy.file)]);
    } finally {
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.each([
  'intact',
  'stable',
  'changed ETag',
  'progressive',
  'progressive socket close',
  'reset bursts',
  'stalled',
  'slow stall',
  'cancelled backoff',
  'invalid total',
  'cancelled',
] as const)(
  'checks every range of an Assemblée archive after full transfers fail (%s)',
  async (entity) => {
    const dir = await mkdtemp(join(tmpdir(), 'frparl-range-'));
    const source = sources['an-scrutins'];
    const bytes = Uint8Array.from(
      jsonArchive({
        'json/vote.json': { scrutin: { uid: 'VTANR5L17V3', note: 'a'.repeat(256 * 1024) } },
      }),
    );
    const md5 = createHash('md5').update(bytes).digest('hex');
    const ranges: { range: string; ifMatch: string | null }[] = [];
    const rangeUrls: string[] = [];
    const abort = new AbortController();
    const cancellation = new Error('Cancelled range fixture');
    let fullTransfers = 0;
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const emptyAt = new Map<number, number[]>();
    vi.mocked(delay).mockImplementation(async (ms = 1, value, options) => {
      if (entity === 'cancelled backoff' && emptyAt.size > 0) abort.abort(cancellation);
      options?.signal?.throwIfAborted();
      now += ms;
      return value;
    });
    vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
      const url = new URL(request);
      if (url.pathname === new URL(source.dataset).pathname) {
        return new Response(
          `<h4>MD5</h4><p>${md5}</p><table><tr><td><code>identifier</code></td><td>Scrutins.json.zip</td></tr><tr><td><code>date</code></td><td>2026-10-04 10:00:00</td></tr></table>`,
        );
      }
      const requestHeaders = new Headers(init.headers);
      const range = requestHeaders.get('range');
      if (!range) {
        fullTransfers++;
        return new Response(bytes.subarray(0, 10), {
          headers: { 'content-length': String(bytes.length) },
        });
      }
      ranges.push({ range, ifMatch: requestHeaders.get('if-match') });
      rangeUrls.push(url.href);
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      const start = Number(first);
      const end = Math.min(Number(last), bytes.length - 1);
      const emptyTimes = emptyAt.get(start) ?? [];
      if (entity === 'slow stall' && start > 0) now += 70_000;
      const stalled = start > 0 && ['stalled', 'slow stall', 'cancelled backoff'].includes(entity);
      if (stalled) {
        emptyTimes.push(now);
        emptyAt.set(start, emptyTimes);
        if (emptyTimes.length > 10) throw new Error('Range retry budget exceeded');
      }
      if (entity === 'reset bursts' && emptyTimes.length < 3) {
        emptyTimes.push(now);
        emptyAt.set(start, emptyTimes);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(Object.assign(new TypeError('range reset'), { code: 'ECONNRESET' }));
            },
          }),
          {
            status: 206,
            headers: {
              'content-range': `bytes ${start}-${end}/${bytes.length}`,
              etag: '"original"',
            },
          },
        );
      }
      if (entity === 'cancelled' && start > 0) abort.abort(cancellation);
      const progressive = entity === 'progressive' || entity === 'progressive socket close';
      const limit = progressive ? 64_000 : 5;
      const body = stalled
        ? new Uint8Array()
        : progressive ||
            (start === 0 &&
              ['stable', 'stalled', 'slow stall', 'cancelled', 'cancelled backoff'].includes(
                entity,
              ))
          ? bytes.subarray(start, Math.min(start + limit, end + 1))
          : bytes.subarray(start, end + 1);
      const total = entity === 'invalid total' && start > 0 ? bytes.length + 1 : bytes.length;
      let sent = false;
      const responseBody =
        entity === 'progressive socket close' && body.length < end - start + 1
          ? new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!sent) {
                  sent = true;
                  controller.enqueue(body);
                } else {
                  // Node fetch emits this when a peer closes before Content-Length bytes arrive.
                  controller.error(
                    new TypeError('terminated', {
                      cause: Object.assign(new Error('other side closed'), {
                        code: 'UND_ERR_SOCKET',
                      }),
                    }),
                  );
                }
              },
            })
          : body;
      return new Response(responseBody, {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end}/${total}`,
          etag: start > 0 && entity === 'changed ETag' ? '"new"' : '"original"',
        },
      });
    });
    try {
      const download = downloadSource('an-scrutins', undefined, dir, abort.signal, undefined);
      if (
        ['intact', 'stable', 'progressive', 'progressive socket close', 'reset bursts'].includes(
          entity,
        )
      ) {
        const copy = await download;
        expect(copy.md5).toBe(md5);
        expect(await readFile(copy.file)).toEqual(Buffer.from(bytes));
        expect(await readdir(dir)).toEqual([basename(copy.file)]);
      } else {
        if (entity === 'cancelled' || entity === 'cancelled backoff')
          await expect(download).rejects.toBe(cancellation);
        else {
          const errors = {
            'changed ETag': 'Archive identity changed during ranged download',
            stalled: 'Truncated archive byte range',
            'slow stall': 'Truncated archive byte range',
            'invalid total': 'Invalid archive Content-Range',
          };
          await expect(download).rejects.toThrow(errors[entity as keyof typeof errors]);
        }
        expect(await readdir(dir)).toEqual([]);
      }
      expect(fullTransfers).toBe(3);
      if (entity === 'stalled') {
        const times = emptyAt.get(5) ?? [];
        expect(times.map((t) => t - (times[0] ?? 0))).toEqual([
          0, 1000, 3000, 7000, 15000, 31000, 63000, 123000,
        ]);
      }
      if (entity === 'reset bursts') {
        expect(ranges.map(({ range }) => range)).toEqual([
          ...Array(4).fill('bytes=0-262143'),
          ...Array(4).fill(`bytes=262144-${bytes.length - 1}`),
        ]);
        for (const times of emptyAt.values()) {
          expect(times.map((t) => t - (times[0] ?? 0))).toEqual([0, 1000, 3000]);
        }
        return;
      }
      const resumedStarts = {
        intact: [],
        stable: [5],
        progressive: [64_000, 128_000, 192_000, 256_000],
        'progressive socket close': [64_000, 128_000, 192_000, 256_000],
        stalled: Array<number>(8).fill(5),
        'slow stall': Array<number>(4).fill(5),
        'cancelled backoff': [5],
        cancelled: [5],
        'changed ETag': [],
        'invalid total': [],
      }[entity];
      expect(ranges).toEqual([
        { range: 'bytes=0-262143', ifMatch: null },
        ...resumedStarts.map((start) => ({
          range: `bytes=${start}-262143`,
          ifMatch: '"original"',
        })),
        ...(['stalled', 'slow stall', 'cancelled', 'cancelled backoff'].includes(entity)
          ? []
          : [{ range: `bytes=262144-${bytes.length - 1}`, ifMatch: '"original"' }]),
      ]);
      if (resumedStarts.length > 0)
        expect(new Set(rangeUrls.slice(0, resumedStarts.length + 1)).size).toBe(
          resumedStarts.length + 1,
        );
    } finally {
      clock.mockRestore();
      vi.mocked(delay).mockRestore();
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
  17_000,
);
