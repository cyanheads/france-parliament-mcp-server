/** @fileoverview Run mirror commands against synthetic exports through the native fetch boundary. */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  readSourceStatus,
  sourceStatusRows,
  sqliteOpener,
  withSnapshot,
} from '../../src/services/mirror/catalog.js';
import { buildGeneration } from '../../src/services/mirror/generation.js';
import { runMirrorCommand } from '../../src/services/mirror/lifecycle.js';
import { sources } from '../../src/services/mirror/source-files.js';
import { openWriterCatalog, WriterBusy } from '../../src/services/mirror/writer-catalog.js';
import { amendmentNumberKey } from '../../src/services/parliament/amendment-number.js';
import { hasAmendmentSearchIndexes } from '../../src/services/parliament/schema.js';
import {
  amendment,
  amendmentArchive,
  assemblyAmendmentId,
  secondAmendmentId,
  sourceExports,
} from './exports-fixture.js';

let dir: string;
const signal = new AbortController().signal;
const expectedDoslegTexts = [
  {
    id: 'dosleg:ancien:119580000',
    public_id: 'senat:tas:1958:0',
    official_url: 'https://www.senat.fr/leg/1958-1959/ta1958_1959_0000.pdf',
  },
  {
    id: 'dosleg:ancien:119720312',
    public_id: 'senat:1972:312',
    official_url: 'https://www.senat.fr/leg/1972-1973/i1972_1973_0312.pdf',
  },
  {
    id: 'dosleg:texte:40',
    public_id: 'senat:2026:17',
    official_url: 'https://www.senat.fr/leg/pjl26-017.html',
  },
  {
    id: 'dosleg:texte:41',
    public_id: 'senat:tas:2026:17',
    official_url: 'https://www.senat.fr/leg/tas26-017.html',
  },
  {
    id: 'dosleg:texte:42',
    public_id: 'senat:tas:1995:42',
    official_url: 'https://www.senat.fr/leg/1995-1996/ta1995_1996_0042.pdf',
  },
  {
    id: 'dosleg:texte:43',
    public_id: 'senat:tas:1996:41',
    official_url: null,
  },
  {
    id: 'dosleg:texte:44',
    public_id: 'senat:1998:141',
    official_url: 'https://www.senat.fr/leg/pjl98-141.html',
  },
  {
    id: 'dosleg:texte:45',
    public_id: null,
    official_url: 'https://www.assemblee-nationale.fr/11/ta/ta0048.asp',
  },
  {
    id: 'dosleg:texte:46',
    public_id: null,
    official_url: 'https://www.senat.fr/leg/ppl20-000.html',
  },
  {
    id: 'dosleg:texte:47',
    public_id: null,
    official_url: null,
  },
  {
    id: 'dosleg:texte:48',
    public_id: 'senat:tas:2026:18',
    official_url: 'https://www.senat.fr/leg/tas26-018.html',
  },
  {
    id: 'dosleg:texte:49',
    public_id: 'senat:tas:2026:22',
    official_url: 'https://www.senat.fr/leg/tas26-022.html',
  },
];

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
      db.prepare("SELECT dossier_id,vote_link FROM votes WHERE id='VTANR5L17V2'").get(),
    ).toEqual({ dossier_id: 'DLR5L17N17', vote_link: 'seance_ref' });
    expect(
      db
        .prepare(
          "SELECT id,public_id,official_url FROM texts WHERE chamber='senat' AND id LIKE 'dosleg:%' ORDER BY id",
        )
        .all(),
    ).toEqual(expectedDoslegTexts);
    expect(
      db
        .prepare(
          'SELECT chamber,vote_id,dossier_id,vote_link FROM vote_dossiers ORDER BY chamber,vote_id,dossier_id',
        )
        .all(),
    ).toEqual([
      {
        chamber: 'assemblee',
        vote_id: 'VTANR5L17V1',
        dossier_id: 'DLR5L17N17',
        vote_link: 'acte_vote_ref',
      },
      {
        chamber: 'assemblee',
        vote_id: 'VTANR5L17V2',
        dossier_id: 'DLR5L17N17',
        vote_link: 'seance_ref',
      },
      {
        chamber: 'senat',
        vote_id: 'scr2026-1',
        dossier_id: 'pjl26-017',
        vote_link: 'date_seance',
      },
    ]);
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

  // Simulate an un-migrated v2 snapshot (stale base-number index SQL, no superseded_amendments or vote_dossiers table).
  const v2Path = join(dir, 'generations', `${upgraded.generation}.sqlite`);
  const v2 = (await sqliteOpener())(v2Path, false);
  try {
    v2.exec(`
      INSERT INTO amendments(key,source_id,revision,id,chamber,number,text_id,public_text_id,stage,filing_date,detail) VALUES
        ('["assemblee","AMANR5L17PO838901B3210P1D1N000508"]','an-amendements','v1','AMANR5L17PO838901B3210P1D1N000508','assemblee','I-508 (2ème Rect)','PRJLANR5L17B3210','PRJLANR5L17B3210','séance','2026-10-02',NULL),
        ('["senat","senat:amd:710"]','sn-ameli','v1','senat:amd:710','senat','7','ameli:60','senat:2026:17','séance','2026-10-01','{"num":"7","rev":"0"}');
      UPDATE amendments SET group_code='GEX-AMELI',
        detail=json_set(detail,'$.group_name','Groupe exemple') WHERE id='senat:amd:71';
      DROP TABLE vote_dossiers;
      DROP TABLE superseded_amendments;
      DROP INDEX amendments_by_base_number;
      DROP INDEX vote_amendments_by_base_number;
      CREATE INDEX amendments_by_base_number ON amendments((upper(number)),filing_date DESC,id);
      CREATE INDEX vote_amendments_by_base_number ON vote_amendments((upper(number)),vote_id);
      DELETE FROM coverage WHERE family='amendments';
      INSERT INTO coverage SELECT chamber,'amendments',stage,min(filing_date),max(filing_date),count(*) FROM amendments GROUP BY chamber,stage;
      UPDATE schema_version SET version=2;
    `);
    expect(hasAmendmentSearchIndexes(v2)).toBe(false);
  } finally {
    v2.close();
  }
  await runMirrorCommand('mirror:refresh', signal, dir);
  const v4Upgraded = await readSourceStatus(dir);
  expect(v4Upgraded.generation).not.toBe(upgraded.generation);
  await withSnapshot((db) => {
    expect(hasAmendmentSearchIndexes(db)).toBe(true);
    expect(db.prepare('SELECT MAX(version) AS version FROM schema_version').get()).toEqual({
      version: 5,
    });
    expect(
      db.prepare("SELECT alias,code FROM amendment_group_routes WHERE alias='GEX-AMELI'").all(),
    ).toEqual([{ alias: 'GEX-AMELI', code: 'GEX' }]);
    expect(
      db
        .prepare(
          'SELECT chamber,vote_id,dossier_id,vote_link FROM vote_dossiers ORDER BY chamber,vote_id,dossier_id',
        )
        .all(),
    ).toEqual([
      {
        chamber: 'assemblee',
        vote_id: 'VTANR5L17V1',
        dossier_id: 'DLR5L17N17',
        vote_link: 'acte_vote_ref',
      },
      {
        chamber: 'assemblee',
        vote_id: 'VTANR5L17V2',
        dossier_id: 'DLR5L17N17',
        vote_link: 'seance_ref',
      },
      {
        chamber: 'senat',
        vote_id: 'scr2026-1',
        dossier_id: 'pjl26-017',
        vote_link: 'date_seance',
      },
    ]);
    expect(db.prepare('SELECT id FROM superseded_amendments ORDER BY id').all()).toEqual([
      { id: 'senat:amd:710' },
    ]);
    expect(
      db
        .prepare(
          "SELECT records FROM coverage WHERE chamber='senat' AND family='amendments' AND stage='séance'",
        )
        .get(),
    ).toEqual({ records: 133 });
    expect(
      db.prepare(`SELECT id FROM amendments WHERE (${amendmentNumberKey})='I-508'`).all(),
    ).toEqual([{ id: 'AMANR5L17PO838901B3210P1D1N000508' }]);
    const plan = db
      .prepare<{ detail: string }>(
        `EXPLAIN QUERY PLAN SELECT id FROM amendments WHERE (${amendmentNumberKey})='I-508'`,
      )
      .all()
      .map((row) => row.detail)
      .join(' ');
    expect(plan).toContain('amendments_by_base_number');
    return true;
  }, dir).then((read) => expect(read).toBe(true));
  // Old v2 file stays untouched, and a follow-up refresh with no changes is a no-op.
  const v2Check = (await sqliteOpener())(v2Path, true);
  try {
    expect(hasAmendmentSearchIndexes(v2Check)).toBe(false);
  } finally {
    v2Check.close();
  }
  await runMirrorCommand('mirror:refresh', signal, dir);
  expect((await readSourceStatus(dir)).generation).toBe(v4Upgraded.generation);

  exports['an-amendements'] = Buffer.from('fixture with matching MD5 but invalid ZIP');
  amendmentBuild = '2026-10-04 10:00:00';
  await runMirrorCommand('mirror:refresh', signal, dir);
  const failed = await readSourceStatus(dir);
  expect(failed.generation).toBe(v4Upgraded.generation);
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
  expect(toppedUp.generation).not.toBe(v4Upgraded.generation);
  expect(
    await withSnapshot(
      (db) =>
        db.prepare("SELECT alias,code FROM amendment_group_routes WHERE alias='GEX-AMELI'").all(),
      dir,
    ),
  ).toEqual([{ alias: 'GEX-AMELI', code: 'GEX' }]);
  expect(
    await withSnapshot(
      (db) =>
        db
          .prepare(
            "SELECT records FROM coverage WHERE chamber='senat' AND family='amendments' AND stage='séance'",
          )
          .get(),
      dir,
    ),
  ).toEqual({ records: 133 });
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

it('rejects vote_dossiers rows with dangling vote or dossier parent keys during verifyStage', async () => {
  const stageValid = join(dir, 'valid.sqlite');
  const catalog = await openWriterCatalog(dir);
  const statuses = sourceStatusRows(catalog.db);
  catalog.close();

  await buildGeneration({
    path: stageValid,
    generation: 'fk-init',
    copies: [],
    publications: [],
    statuses: statuses.map((row) => ({ ...row })),
    signal,
    overlayOnly: false,
  });

  const open = await sqliteOpener();
  const seed = open(stageValid, false);
  try {
    seed.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N52428','PLF 2026'),
        ('an-dossiers','v1','assemblee','DLR5L17N53597','49.3 partie 1');
      INSERT INTO votes(source_id,revision,chamber,id,date,dossier_id,vote_link) VALUES
        ('an-scrutins','v1','assemblee','VTANR5L17V5154','2026-01-23',NULL,'acte_vote_ref');
      INSERT INTO vote_dossiers(source_id,revision,chamber,vote_id,dossier_id,vote_link) VALUES
        ('an-scrutins','v1','assemblee','VTANR5L17V5154','DLR5L17N52428','acte_vote_ref'),
        ('an-scrutins','v1','assemblee','VTANR5L17V5154','DLR5L17N53597','acte_vote_ref');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
      INSERT INTO votes_fts(votes_fts) VALUES ('rebuild');
    `);
  } finally {
    seed.close();
  }

  // Valid multi-dossier rows pass verifyStage
  await buildGeneration({
    path: stageValid,
    generation: 'fk-valid',
    copies: [],
    publications: [],
    statuses: statuses.map((row) => ({ ...row })),
    signal,
    overlayOnly: true,
  });

  // Dangling dossier_id fails verifyStage
  const badDossier = open(stageValid, false);
  try {
    badDossier.exec(`
      INSERT INTO vote_dossiers(source_id,revision,chamber,vote_id,dossier_id,vote_link)
      VALUES ('an-scrutins','v1','assemblee','VTANR5L17V5154','DLR5L17N99999','acte_vote_ref');
    `);
  } finally {
    badDossier.close();
  }
  await expect(
    buildGeneration({
      path: stageValid,
      generation: 'fk-bad-dossier',
      copies: [],
      publications: [],
      statuses: statuses.map((row) => ({ ...row })),
      signal,
      overlayOnly: true,
    }),
  ).rejects.toThrow('Invalid parent relationship in vote_dossiers');

  // Fix dossier_id, then introduce a dangling vote_id -> also fails verifyStage
  const badVote = open(stageValid, false);
  try {
    badVote.exec(`
      DELETE FROM vote_dossiers WHERE dossier_id='DLR5L17N99999';
      INSERT INTO vote_dossiers(source_id,revision,chamber,vote_id,dossier_id,vote_link)
      VALUES ('an-scrutins','v1','assemblee','VTANR5L17V99999','DLR5L17N52428','acte_vote_ref');
    `);
  } finally {
    badVote.close();
  }
  await expect(
    buildGeneration({
      path: stageValid,
      generation: 'fk-bad-vote',
      copies: [],
      publications: [],
      statuses: statuses.map((row) => ({ ...row })),
      signal,
      overlayOnly: true,
    }),
  ).rejects.toThrow('Invalid parent relationship in vote_dossiers');
});

it('upgrades v4 snapshots via migration v5 on overlay-only refresh without re-downloading archives', async () => {
  const exports = sourceExports();
  let downloads = 0;
  vi.stubGlobal('fetch', async (request: string, init: RequestInit) => {
    const url = new URL(request);
    for (const sourceId of Object.keys(exports) as (keyof typeof exports)[]) {
      const { dataset, url: sourceUrl } = sources[sourceId];
      const data = exports[sourceId];
      if (sourceId.startsWith('an-') && `${url.origin}${url.pathname}` === dataset) {
        const md5 = createHash('md5').update(data).digest('hex');
        return new Response(
          `<h4>MD5</h4><p>${md5}</p><table><tr><td><code>identifier</code></td><td>${basename(sourceUrl)}</td></tr><tr><td><code>date</code></td><td>2026-10-04 09:00:00</td></tr></table>`,
        );
      }
      if (`${url.origin}${url.pathname}` === sourceUrl) {
        const etag = '"v4-fixture"';
        if (new Headers(init.headers).get('if-none-match') === etag)
          return new Response(null, { status: 304 });
        downloads++;
        return new Response(Uint8Array.from(data), { headers: { etag } });
      }
    }
    throw Error(`Unexpected fixture URL ${url.href}`);
  });

  await runMirrorCommand('mirror:init', signal, dir);
  const initial = await readSourceStatus(dir);
  const downloadsAfterInit = downloads;

  // Downgrade active generation to a v4 snapshot with legacy text public_ids, /leg/leg/ URLs, and unlinked Assemblée ordinary/non-ordinary votes.
  const v4Path = join(dir, 'generations', `${initial.generation}.sqlite`);
  const v4 = (await sqliteOpener())(v4Path, false);
  try {
    v4.exec(`
      UPDATE texts SET public_id='senat:2026:17' WHERE id='dosleg:texte:41';
      UPDATE texts SET public_id='senat:1995:42' WHERE id='dosleg:texte:42';
      UPDATE texts SET public_id='senat:1996:41' WHERE id='dosleg:texte:43';
      UPDATE texts SET public_id='senat:1997:48' WHERE id='dosleg:texte:45';
      UPDATE texts SET public_id='senat:2020:0' WHERE id='dosleg:texte:46';
      UPDATE texts SET public_id='senat:2021:-1' WHERE id='dosleg:texte:47';
      UPDATE texts SET public_id='senat:2026:18', official_url='https://www.senat.fr/leg/leg/tas26-018.html' WHERE id='dosleg:texte:48';
      UPDATE texts SET public_id='senat:2026:22' WHERE id='dosleg:texte:49';
      UPDATE texts SET public_id='senat:1958:0' WHERE id='dosleg:ancien:119580000';
      UPDATE texts SET official_url='https://www.senat.fr/leg/leg/1972-1973/i1972_1973_0312.pdf' WHERE id='dosleg:ancien:119720312';
      UPDATE source_status SET skipped='{"an_vote_without_dossier":5}' WHERE source_id='an-scrutins';
      DELETE FROM vote_dossiers WHERE chamber='assemblee' AND vote_id='VTANR5L17V2';
      UPDATE votes SET dossier_id=NULL, vote_link=NULL WHERE chamber='assemblee' AND id='VTANR5L17V2';
      INSERT INTO dossiers(source_id,revision,chamber,id,title) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N18','Dossier partagé'),
        ('an-dossiers','v1','assemblee','DLR5L17N19','Dossier CMP');
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,ordinal,code,detail) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N17','L17-SHARED-1',10,'AN21-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDSSHARED"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N18','L17-SHARED-2',0,'AN21-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDSSHARED"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N19','L17-CMP',0,'CMP-DEBATS-AN-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDSCMP"}');
      INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type,dossier_id,vote_link,detail) VALUES
        ('an-scrutins','v1','assemblee','VTANR5L17V3','3','2026-10-03','Vote solennel unique','adopted','solennel',NULL,NULL,'{"seanceRef":"RUANR5L17S2026IDS17","objet":{"dossierLegislatif":null}}'),
        ('an-scrutins','v1','assemblee','VTANR5L17V4','4','2026-10-03','Vote ordinaire séance partagée','adopted','ordinaire',NULL,NULL,'{"seanceRef":"RUANR5L17S2026IDSSHARED","objet":{"dossierLegislatif":null}}'),
        ('an-scrutins','v1','assemblee','VTANR5L17V5','5','2026-10-03','Vote ordinaire CMP','adopted','ordinaire',NULL,NULL,'{"seanceRef":"RUANR5L17S2026IDSCMP","objet":{"dossierLegislatif":null}}'),
        ('an-scrutins','v1','assemblee','VTANR5L17V6','6','2026-10-03','Vote censure unique','rejected','censure',NULL,NULL,'{"seanceRef":"RUANR5L17S2026IDS17","objet":{"dossierLegislatif":null}}');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
      INSERT INTO votes_fts(votes_fts) VALUES ('rebuild');
      UPDATE schema_version SET version=4;
    `);
    expect(hasAmendmentSearchIndexes(v4)).toBe(false);
  } finally {
    v4.close();
  }

  await runMirrorCommand('mirror:refresh', signal, dir);
  const v5 = await readSourceStatus(dir);
  expect(v5.generation).not.toBe(initial.generation);
  expect(downloads).toBe(downloadsAfterInit);

  await withSnapshot((db) => {
    expect(hasAmendmentSearchIndexes(db)).toBe(true);
    expect(db.prepare('SELECT MAX(version) AS version FROM schema_version').get()).toEqual({
      version: 5,
    });
    expect(
      db
        .prepare("SELECT id,public_id,official_url FROM texts WHERE chamber='senat' ORDER BY id")
        .all(),
    ).toEqual([
      { id: 'ameli:60', public_id: 'senat:2026:17', official_url: null },
      ...expectedDoslegTexts,
    ]);
    expect(
      db
        .prepare("SELECT id,dossier_id,vote_link FROM votes WHERE chamber='assemblee' ORDER BY id")
        .all(),
    ).toEqual([
      { id: 'VTANR5L17V1', dossier_id: 'DLR5L17N17', vote_link: 'acte_vote_ref' },
      { id: 'VTANR5L17V2', dossier_id: 'DLR5L17N17', vote_link: 'seance_ref' },
      { id: 'VTANR5L17V3', dossier_id: null, vote_link: null },
      { id: 'VTANR5L17V4', dossier_id: null, vote_link: null },
      { id: 'VTANR5L17V5', dossier_id: 'DLR5L17N19', vote_link: 'seance_ref' },
      { id: 'VTANR5L17V6', dossier_id: null, vote_link: null },
    ]);
    expect(
      db
        .prepare(
          "SELECT vote_id,dossier_id,vote_link FROM vote_dossiers WHERE chamber='assemblee' ORDER BY vote_id,dossier_id",
        )
        .all(),
    ).toEqual([
      { vote_id: 'VTANR5L17V1', dossier_id: 'DLR5L17N17', vote_link: 'acte_vote_ref' },
      { vote_id: 'VTANR5L17V2', dossier_id: 'DLR5L17N17', vote_link: 'seance_ref' },
      { vote_id: 'VTANR5L17V5', dossier_id: 'DLR5L17N19', vote_link: 'seance_ref' },
    ]);
    const skippedRow = db
      .prepare<{ skipped: string | null }>(
        "SELECT skipped FROM source_status WHERE source_id='an-scrutins'",
      )
      .get();
    expect(JSON.parse(skippedRow?.skipped ?? '{}')).toEqual({
      an_anonymous_vote_group: 2,
      an_orphan_vote_position: 1,
      an_vote_without_dossier: 3,
    });
    return true;
  }, dir).then((ok) => expect(ok).toBe(true));

  // Old v4 file stays untouched, and a follow-up refresh with no changes is a no-op.
  const v4Check = (await sqliteOpener())(v4Path, true);
  try {
    expect(hasAmendmentSearchIndexes(v4Check)).toBe(false);
  } finally {
    v4Check.close();
  }
  await runMirrorCommand('mirror:refresh', signal, dir);
  expect((await readSourceStatus(dir)).generation).toBe(v5.generation);
}, 30_000);
