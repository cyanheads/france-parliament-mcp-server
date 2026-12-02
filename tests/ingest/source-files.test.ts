/** @fileoverview Verify download identity against fresh Assemblée build metadata. */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { downloadSource, sources } from '../../src/services/mirror/source-files.js';
import { jsonArchive } from './archive-fixture.js';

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
