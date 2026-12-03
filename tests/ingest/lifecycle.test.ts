/** @fileoverview Run mirror commands against synthetic exports through the native fetch boundary. */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readSourceStatus, sqliteOpener, withSnapshot } from '../../src/services/mirror/catalog.js';
import { runMirrorCommand } from '../../src/services/mirror/lifecycle.js';
import { sources } from '../../src/services/mirror/source-files.js';
import { openWriterCatalog, WriterBusy } from '../../src/services/mirror/writer-catalog.js';
import {
  amendment,
  amendmentArchive,
  assemblyAmendmentId,
  secondAmendmentId,
  sourceExports,
} from './exports-fixture.js';

let dir: string;
const signal = new AbortController().signal;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'frparl-ingest-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

it('publishes cross-chamber joins and preserves the last good generation between failed and changed builds', async () => {
  const exports = sourceExports();
  let amendmentBuild = '2026-10-04 09:00:00';
  const details: string[] = [];
  const requests: string[] = [];
  const feedEntry = `https://www.assemblee-nationale.fr/dyn/opendata/${assemblyAmendmentId}.xml`;
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    const url = new URL(request);
    requests.push(url.href);
    if (url.pathname.endsWith('.csv')) {
      return new Response(`2026-10-05 09:00:00;${feedEntry}\n2026-10-05 10:00:00;${feedEntry}\n`);
    }
    if (url.pathname.endsWith(`/${assemblyAmendmentId}.json`)) {
      details.push(url.searchParams.get('publication') ?? '');
      return Response.json(amendment(assemblyAmendmentId, '<p>Nouveau vocabulaire</p>'));
    }
    for (const sourceId of Object.keys(exports) as (keyof typeof exports)[]) {
      const { dataset, url: sourceUrl } = sources[sourceId];
      const data = exports[sourceId];
      if (sourceId.startsWith('an-') && `${url.origin}${url.pathname}` === dataset) {
        const md5 = createHash('md5').update(data).digest('hex');
        const built = sourceId === 'an-amendements' ? amendmentBuild : '2026-10-04 09:00:00';
        return new Response(
          `<h4>MD5</h4><p>${md5}</p><table><tr><td><code>identifier</code></td><td>${basename(sourceUrl)}</td></tr><tr><td><code>date</code></td><td>${built}</td></tr></table>`,
        );
      }
      if (`${url.origin}${url.pathname}` === sourceUrl) {
        const etag = '"fixture"';
        if (new Headers(init.headers).get('if-none-match') === etag)
          return new Response(null, { status: 304 });
        return new Response(Uint8Array.from(data), { headers: { etag } });
      }
    }
    throw Error(`Unexpected fixture URL ${url.href}`);
  });

  expect(await readSourceStatus(dir)).toEqual({ generation: null, sources: [] });
  await expect(runMirrorCommand('mirror:verify', signal, dir)).rejects.toThrow('Mirror is empty');
  await runMirrorCommand('mirror:init', signal, dir);
  const initial = await readSourceStatus(dir);
  expect(initial.generation).toEqual(expect.any(String));
  const source = (status: typeof initial, id: string) =>
    status.sources.find((row) => row.source_id === id);
  expect(JSON.parse(source(initial, 'an-scrutins')?.skipped ?? '{}')).toMatchObject({
    an_anonymous_vote_group: 2,
    an_orphan_vote_position: 1,
  });
  expect(JSON.parse(source(initial, 'an-amendements')?.skipped ?? '{}')).toEqual({
    an_amendment_incorrect_data: 1,
  });
  expect(JSON.parse(source(initial, 'sn-dosleg')?.skipped ?? '{}')).toMatchObject({
    dossier_missing_signet: 1,
    orphan_vote_position: 1,
  });
  expect(JSON.parse(source(initial, 'sn-ameli')?.skipped ?? '{}')).toMatchObject({
    orphan_amendment_signer: 1,
  });

  await withSnapshot((db) => {
    expect(db.prepare('SELECT an_id,sn_id FROM member_bridge').all()).toEqual([
      { an_id: 'PA1', sn_id: '01001A' },
    ]);
    expect(db.prepare('SELECT an_id,sn_id FROM dossier_bridge').all()).toEqual([
      { an_id: 'DLR5L17N17', sn_id: 'pjl26-017' },
    ]);
    expect(
      db.prepare("SELECT parent_id FROM dossier_events WHERE event_id='L17-VOTE'").get(),
    ).toEqual({ parent_id: 'L17-LECTURE' });
    expect(
      db
        .prepare(
          "SELECT json_extract(detail,'$.authors[1].name') AS author FROM dossier_events WHERE event_id='texte:40'",
        )
        .get(),
    ).toEqual({ author: 'Zoé Exemple' });
    expect(
      db.prepare("SELECT dossier_id,vote_link FROM votes WHERE id='VTANR5L17V1'").get(),
    ).toEqual({ dossier_id: 'DLR5L17N17', vote_link: 'acte_vote_ref' });
    expect(
      db
        .prepare(
          "SELECT group_key,group_code FROM vote_groups WHERE vote_id='VTANR5L17V1' ORDER BY group_key",
        )
        .all(),
    ).toEqual([
      { group_key: 'PO0:0', group_code: null },
      { group_key: 'PO0:1', group_code: null },
    ]);
    expect(
      db
        .prepare(
          "SELECT group_code,position,delegation FROM vote_positions WHERE member_id='PA1' AND vote_id='VTANR5L17V1'",
        )
        .get(),
    ).toEqual({ group_code: 'GEX', position: 'pour', delegation: 1 });
    expect(
      db
        .prepare("SELECT group_code,pour,provenance FROM vote_groups WHERE vote_id='scr2026-1'")
        .get(),
    ).toEqual({ group_code: 'GEX', pour: 1, provenance: 'derived' });
    expect(
      db
        .prepare(
          "SELECT json_extract(detail,'$.text') AS text FROM vote_corrections WHERE vote_id='scr2026-1'",
        )
        .get(),
    ).toEqual({ text: 'Correction\tavec tabulation' });
    expect(
      db.prepare("SELECT amendment_id FROM vote_amendments WHERE vote_id='scr2026-1'").get(),
    ).toEqual({ amendment_id: 'senat:amd:71' });
    expect(
      db
        .prepare(
          "SELECT kind,role,membership_id FROM memberships WHERE chamber='senat' AND kind='delegation'",
        )
        .get(),
    ).toEqual({ kind: 'delegation', role: 'Président', membership_id: '9:5' });
    expect(
      db
        .prepare(
          "SELECT number,dispositif,expose,fate,public_text_id FROM amendments WHERE id='senat:amd:71'",
        )
        .get(),
    ).toEqual({
      number: '7 rectifié',
      dispositif: '<p>Crédit–test €</p>',
      expose: 'Exposé\navec tabulation\tfinale',
      fate: 'adopted',
      public_text_id: 'senat:2026:17',
    });
    expect(
      db
        .prepare(
          "SELECT member_id,role FROM amendment_signers WHERE amendment_id='senat:amd:71' ORDER BY ordinal",
        )
        .all(),
    ).toEqual([
      { member_id: '01001A', role: 'author' },
      { member_id: '01002B', role: 'cosigner' },
    ]);
    expect(
      db
        .prepare("SELECT related_id FROM amendment_relations WHERE amendment_id='senat:amd:72'")
        .get(),
    ).toEqual({ related_id: 'senat:amd:71' });
    expect(
      db.prepare("SELECT count(*) AS count FROM amendments WHERE chamber='senat'").get(),
    ).toEqual({ count: 133 });
    expect(
      db
        .prepare(
          "SELECT fate,raw_fate FROM amendments WHERE id LIKE 'senat:amd:111035%' ORDER BY id",
        )
        .all(),
    ).toEqual([
      { fate: 'fell', raw_fate: 'Tombé' },
      { fate: 'inadmissible', raw_fate: 'Tombé' },
      { fate: null, raw_fate: 'Satisfait ou sans objet' },
      { fate: null, raw_fate: '' },
    ]);
    expect(db.prepare("SELECT id FROM amendments WHERE id='senat:amd:1126'").get()).toEqual({
      id: 'senat:amd:1126',
    });
    expect(
      db
        .prepare('SELECT dossier_id,cosigner_count FROM amendments WHERE id=?')
        .get(secondAmendmentId),
    ).toEqual({ dossier_id: null, cosigner_count: 0 });
    return true;
  }, dir).then((read) => expect(read).toBe(true));

  const downloadCount = requests.length;
  await runMirrorCommand('mirror:verify', signal, dir);
  expect(requests).toHaveLength(downloadCount);
  await runMirrorCommand('mirror:refresh', signal, dir);
  expect((await readSourceStatus(dir)).generation).toBe(initial.generation);
  expect(requests.filter((url) => url.includes('Amendements.json.zip'))).toHaveLength(1);

  const legacyPath = join(dir, 'generations', `${initial.generation}.sqlite`);
  const legacy = (await sqliteOpener())(legacyPath, false);
  try {
    legacy.exec('DROP INDEX amendments_by_base_number; UPDATE schema_version SET version=1;');
  } finally {
    legacy.close();
  }
  await runMirrorCommand('mirror:refresh', signal, dir);
  const upgraded = await readSourceStatus(dir);
  expect(upgraded.generation).not.toBe(initial.generation);
  const numberIndex = "SELECT name FROM sqlite_master WHERE name='amendments_by_base_number'";
  expect(await withSnapshot((db) => db.prepare(numberIndex).get(), dir)).toMatchObject({
    name: 'amendments_by_base_number',
  });
  const old = (await sqliteOpener())(legacyPath, true);
  try {
    expect(old.prepare(numberIndex).get()).toBeUndefined();
  } finally {
    old.close();
  }

  exports['an-amendements'] = Buffer.from('fixture with matching MD5 but invalid ZIP');
  amendmentBuild = '2026-10-04 10:00:00';
  await runMirrorCommand('mirror:refresh', signal, dir);
  const failed = await readSourceStatus(dir);
  expect(failed.generation).toBe(upgraded.generation);
  expect(source(failed, 'an-amendements')).toMatchObject({
    revision: source(initial, 'an-amendements')?.revision,
    last_error: 'Source could not be imported and validated',
  });
  expect(
    await withSnapshot(
      (db) =>
        db
          .prepare('SELECT dispositif,cosigner_count FROM amendments WHERE id=?')
          .get(assemblyAmendmentId),
      dir,
    ),
  ).toEqual({ dispositif: '<p>Texte initial</p>', cosigner_count: 1 });

  await runMirrorCommand('mirror:top-up', signal, dir);
  expect(details).toEqual(['2026-10-05T08:00:00.000Z']);
  const toppedUp = await readSourceStatus(dir);
  expect(toppedUp.generation).not.toBe(upgraded.generation);
  expect(
    await withSnapshot(
      (db) =>
        db
          .prepare(`
    SELECT a.id,a.dossier_id,a.cosigner_count,a.source_id FROM amendments_fts
    JOIN amendments a ON a.rowid=amendments_fts.rowid WHERE amendments_fts MATCH 'vocabulaire'
  `)
          .all(),
      dir,
    ),
  ).toEqual([
    {
      id: assemblyAmendmentId,
      dossier_id: 'DLR5L17N17',
      cosigner_count: 0,
      source_id: 'an-publication',
    },
  ]);
  expect(
    await withSnapshot(
      (db) =>
        db
          .prepare(
            'SELECT member_id,ordinal FROM amendment_signers WHERE amendment_id=? ORDER BY ordinal',
          )
          .all(assemblyAmendmentId),
      dir,
    ),
  ).toEqual([{ member_id: 'PA1', ordinal: 0 }]);

  exports['an-amendements'] = amendmentArchive(false);
  amendmentBuild = '2026-10-06 09:00:00';
  await runMirrorCommand('mirror:refresh', signal, dir);
  expect((await readSourceStatus(dir)).generation).not.toBe(toppedUp.generation);
  expect(
    await withSnapshot(
      (db) => db.prepare("SELECT id,source_id FROM amendments WHERE chamber='assemblee'").all(),
      dir,
    ),
  ).toEqual([{ id: assemblyAmendmentId, source_id: 'an-amendements' }]);
  expect(await readdir(join(dir, 'generations'))).toHaveLength(2);
}, 30_000);

it('fences concurrent writers and releases the lease after cancellation', async () => {
  const writer = await openWriterCatalog(dir);
  try {
    await expect(openWriterCatalog(dir)).rejects.toBeInstanceOf(WriterBusy);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const interval = vi.spyOn(globalThis, 'setInterval');
    await runMirrorCommand('mirror:init', signal, dir);
    expect(fetch).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalledWith(expect.any(Function), 60_000);
    interval.mockRestore();
  } finally {
    writer.close();
  }

  const abort = new AbortController();
  const reason = new Error('Cancelled by fixture caller');
  const fetch = vi.fn(async () => {
    abort.abort(reason);
    throw reason;
  });
  vi.stubGlobal('fetch', fetch);
  await expect(runMirrorCommand('mirror:init', abort.signal, dir)).rejects.toBe(reason);
  expect(fetch).toHaveBeenCalled();
  expect((await readSourceStatus(dir)).generation).toBeNull();
  expect(await readdir(join(dir, 'downloads'))).toEqual([]);
  const successor = await openWriterCatalog(dir);
  successor.close();
});
