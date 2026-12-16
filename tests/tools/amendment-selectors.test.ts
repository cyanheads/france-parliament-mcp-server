/** @fileoverview Exact amendment discovery and reciprocal links on published snapshots. */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { getDossierTool } from '../../src/mcp-server/tools/definitions/get-dossier.tool.js';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import {
  amendmentNumberKey,
  baseAmendmentNumber,
  senatRevisionSuffixes,
} from '../../src/services/parliament/amendment-number.js';
import { dossierId } from '../../src/services/parliament/identifiers.js';
import {
  amendmentColumns,
  rebuildSupersededAmendments,
} from '../../src/services/parliament/schema.js';
import { rebuildAmendmentGroupSpans } from '../../src/services/senat/amendment-groups.js';
import { editToolSnapshot, memberUrl, toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot();

function updateFixture(sql: string) {
  return editToolSnapshot((db) => {
    db.exec(sql);
  });
}

beforeEach(async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date,end_date) VALUES
        ('fixture','v1','senat','12345A','group1','group','UC','Groupe Union Centriste et Indépendants','2024-10-01',NULL),
        ('fixture','v1','senat','12346A','group2','group','HIST','Groupe Union Centriste et Indépendants','2024-10-01','2024-12-31');
      INSERT INTO votes(source_id,revision,chamber,id,date,dossier_id,vote_link,detail) VALUES
        ('fixture','v1','senat','scr2024-8','2025-02-01','pjl24-100','date_seance',
          '{"amendable_text":"senat:2024:100","sitting_date":"2025-02-01"}');
      INSERT INTO vote_dossiers(source_id,revision,chamber,vote_id,dossier_id,vote_link) VALUES
        ('fixture','v1','senat','scr2024-8','pjl24-100','date_seance');
      INSERT INTO vote_amendments(source_id,revision,chamber,vote_id,number) VALUES
        ('fixture','v1','senat','scr2024-8','II-12');
      INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,group_code,stage,filing_date,raw_fate,detail) VALUES
        ('base','senat:amd:12','senat','II-12','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-01',NULL,'{"num":"II-12","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
        ('rect','senat:amd:13','senat','II-12 rectifié','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-31','Adopté','{"num":"II-12","rev":"1","group_name":"groupe Union Centriste et Indépendants"}'),
        ('late','senat:amd:14','senat','II-12 rectifié ter','ameli:1','senat:2024:100','pjl24-100',NULL,'séance','2025-02-02',NULL,'{"num":"II-12","rev":"3"}'),
        ('committee','senat:amd:15','senat','II-12','ameli:2','senat:2024:100','pjl24-100',NULL,'commission','2025-01-31',NULL,'{"num":"II-12","rev":"0"}'),
        ('historic','senat:amd:16','senat','II-120','ameli:3','senat:2024:100','pjl24-100','UCI','séance','2024-12-01',NULL,'{"num":"II-120","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
        ('active-uci-1','senat:amd:18','senat','II-18','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-31',NULL,'{"num":"II-18","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
        ('active-uci-2','senat:amd:19','senat','II-19','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-01',NULL,'{"num":"II-19","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
        ('assembly','AMANR5L17PO838901B3211P0D1N000643','assemblee','643 (Rect)',NULL,'PRJLANR5L17B3211','DLR5L17N10','UC','séance','2025-01-31',NULL,NULL);
    `);
    rebuildSupersededAmendments(db);
  });
});

it('preserves raw group codes and previously published links', async () => {
  const groups = await runToolContract(searchAmendmentsTool, { group: 'uci' });
  expect(groups.structuredContent).toMatchObject({ total: 3 });
  expect(groups.structuredContent).toHaveProperty('items', [
    expect.objectContaining({ group_code: 'UCI' }),
    expect.objectContaining({ group_code: 'UCI' }),
    expect.objectContaining({ group_code: 'UCI' }),
  ]);
  const vote = await runToolContract(getVoteTool, { id: 'scr2024-7' });
  expect(vote.structuredContent).toMatchObject({
    vote: { amendments: [{ number: 'I-7', amendment_id: 'senat:amd:7' }] },
  });
});

it('resolves eligible rectifications both ways on an older published snapshot', async () => {
  const vote = await runToolContract(getVoteTool, { id: 'scr2024-8' });
  const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:12', 'senat:amd:13'] });
  expect.soft(vote.structuredContent).toMatchObject({
    vote: { amendments: [{ number: 'II-12', amendment_id: 'senat:amd:13' }] },
  });
  expect.soft(vote.content[0]).toMatchObject({ text: expect.stringContaining('senat:amd:13') });
  expect.soft(detail.structuredContent).toMatchObject({
    items: [
      { id: 'senat:amd:12', votes: [] },
      { id: 'senat:amd:13', votes: [{ id: 'scr2024-8' }] },
    ],
  });
  expect(detail.content[0]).toMatchObject({ text: expect.stringContaining('scr2024-8') });
});

it('resolves tied revisions only with one published outcome and keeps separate texts unresolved', async () => {
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,stage,filing_date,detail)
    VALUES ('same-revision','senat:amd:17','senat','II-12 rectifié','ameli:1','senat:2024:100',
      'pjl24-100','séance','2025-01-30','{"num":"II-12","rev":"1"}');
  `);
  const vote = () => runToolContract(getVoteTool, { id: 'scr2024-8' });
  const expected = (amendment_id: string | null) => ({
    vote: { amendments: [{ number: 'II-12', amendment_id }] },
  });
  expect((await vote()).structuredContent).toMatchObject(expected('senat:amd:13'));
  await updateFixture("UPDATE amendments SET raw_fate='Rejeté' WHERE id='senat:amd:17'");
  expect((await vote()).structuredContent).toMatchObject(expected(null));
  await updateFixture(
    "UPDATE amendments SET text_id='ameli:2',raw_fate=NULL WHERE id='senat:amd:17'",
  );
  expect((await vote()).structuredContent).toMatchObject(expected(null));
});

it('searches by normalized number with ordinary paging and no prefix matches', async () => {
  await updateFixture('DROP INDEX amendments_by_base_number');
  // Only the surviving revision on ameli:1 appears in séance search.
  const seanceOnly = await runToolContract(searchAmendmentsTool, {
    number: 'ii-12 rect.',
    text_id: 'senat:2024:100',
    stage: 'séance',
  });
  expect.soft(seanceOnly.structuredContent).toMatchObject({
    total: 1,
    next_offset: null,
    items: [{ id: 'senat:amd:14', number: 'II-12 rectifié ter' }],
  });
  // Across both stages (distinct text_ids ameli:1 and ameli:2), both surviving rows page cleanly.
  for (const [offset, items, next_offset] of [
    [0, [{ id: 'senat:amd:14', number: 'II-12 rectifié ter' }], 1],
    [1, [{ id: 'senat:amd:15', number: 'II-12' }], null],
    [5, [], null],
  ] as const) {
    const result = await runToolContract(searchAmendmentsTool, {
      number: 'ii-12 rect.',
      text_id: 'senat:2024:100',
      limit: 1,
      offset,
    });
    expect.soft(result.structuredContent).toMatchObject({ items, total: 2, next_offset });
    if (items.length)
      expect
        .soft(result.content[0])
        .toMatchObject({ text: expect.stringContaining(items[0].number) });
  }
  const assembly = await runToolContract(searchAmendmentsTool, {
    chamber: 'assemblee',
    number: '643',
  });
  expect
    .soft(assembly.structuredContent)
    .toMatchObject({ total: 1, items: [{ number: '643 (Rect)' }] });
  const empty = await runToolContract(searchAmendmentsTool, { number: '9999' });
  expect.soft(empty.structuredContent).toMatchObject({ items: [], total: 0, next_offset: null });
  const invalid = await runToolContract(searchAmendmentsTool, { number: {} });
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
});

it('uses exact number search on an indexed generation and preserves the text cap', async () => {
  await updateFixture(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<26)
    INSERT INTO amendments(key,id,chamber,number,filing_date,dispositif)
    SELECT 'bulk'||i,'senat:amd:'||(100+i),'senat','COM-19 rectifié (16)','2025-01-31','Texte complet' FROM n;
  `);
  const first = await runToolContract(searchAmendmentsTool, {
    number: 'COM-19',
    include_text: true,
    limit: 100,
  });
  expect(first.structuredContent).toMatchObject({
    total: 26,
    next_offset: 25,
    effective_limit: 25,
  });
  expect(first.structuredContent).toHaveProperty('items.length', 25);
  expect(first.content[0]).toMatchObject({ text: expect.stringContaining('Texte complet') });
  const last = await runToolContract(searchAmendmentsTool, {
    number: 'COM-19 rectifié (16)',
    offset: 25,
  });
  expect(last.structuredContent).toMatchObject({
    total: 26,
    next_offset: null,
    items: [{ id: 'senat:amd:126' }],
  });
  const wrongPrefix = await runToolContract(searchAmendmentsTool, { number: '19' });
  expect(wrongPrefix.structuredContent).toMatchObject({ total: 0, items: [] });
});

it('accepts the published Sénat suffix in vote search', async () => {
  const check = async () => {
    const result = await runToolContract(searchVotesTool, { amendment_number: 'ii-12 rectifié' });
    expect.soft(result.structuredContent).toMatchObject({ total: 1, items: [{ id: 'scr2024-8' }] });
    expect.soft(result.content[0]).toMatchObject({ text: expect.stringContaining('scr2024-8') });
  };
  await check();
  await updateFixture("UPDATE vote_amendments SET number='II-12 rect.' WHERE vote_id='scr2024-8'");
  await check();
});

it('finds aliases using filing attribution, keeping Assembly and historic identity separate', async () => {
  await updateFixture(
    'DROP TABLE amendment_group_spans; DROP INDEX amendments_by_group_label_date;',
  );
  const result = await runToolContract(searchAmendmentsTool, { group: 'uc', limit: 2 });
  expect.soft(result.structuredContent).toMatchObject({
    total: 3,
    next_offset: 2,
    items: [
      { id: 'AMANR5L17PO838901B3211P0D1N000643', group_code: 'UC' },
      { id: 'senat:amd:18', group_code: 'UCI' },
    ],
  });
  expect
    .soft(result.content[0])
    .toMatchObject({ text: expect.stringContaining('"group_code":"UCI"') });
  const last = await runToolContract(searchAmendmentsTool, { group: 'UC', offset: 2 });
  expect(last.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:19' }],
    total: 3,
    next_offset: null,
  });
});

it('uses staged dated aliases without changing the original group attribution', async () => {
  await editToolSnapshot(rebuildAmendmentGroupSpans);
  const run = async (group: string) =>
    runToolContract(searchAmendmentsTool, {
      group,
      text_id: 'senat:2024:100',
      from_date: '2025-01-01',
    });
  for (const group of ['UC', 'UCI']) {
    const result = await run(group);
    expect(result.structuredContent).toMatchObject({
      total: 2,
      items: [
        { id: 'senat:amd:18', group_code: 'UCI' },
        { id: 'senat:amd:19', group_code: 'UCI' },
      ],
    });
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('"group_code":"UCI"'),
    });
  }
  const empty = await run('UNKNOWN');
  expect(empty.structuredContent).toMatchObject({
    total: 0,
    items: [],
    notices: [expect.stringContaining('AMELI group code')],
  });
  expect(empty.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('AMELI group code') }),
    ]),
  );
  const assemblyMiss = await runToolContract(searchAmendmentsTool, {
    chamber: 'assemblee',
    group: 'UNKNOWN',
  });
  expect(assemblyMiss.structuredContent).toMatchObject({
    notices: [expect.stringContaining('broaden the filing dates')],
  });
  expect(JSON.stringify(assemblyMiss.content)).not.toContain('AMELI');
});

it('matches Assemblée ordinal rectifications, Sénat rect. suffixes, and keeps JS and SQLite normalization aligned', async () => {
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,stage,filing_date) VALUES
      ('an-508','AMANR5L17PO838901B3210P1D1N000508','assemblee','I-508 (2ème Rect)','PRJLANR5L17B3210','PRJLANR5L17B3210','DLR5L17N54629','séance','2026-10-20'),
      ('an-1er','AMANR5L17PO838901B3210P1D1N000509','assemblee','I-509 (1er Rect)','PRJLANR5L17B3210','PRJLANR5L17B3210','DLR5L17N54629','séance','2026-10-20'),
      ('an-3e','AMANR5L17PO838901B3210P1D1N000510','assemblee','I-510 (3ème Rect)','PRJLANR5L17B3210','PRJLANR5L17B3210','DLR5L17N54629','séance','2026-10-20'),
      ('sn-rect-bis','senat:amd:201','senat','42 rect. quindecies','ameli:20','senat:2025:800','ppl24-661','séance','2026-07-07'),
      ('sn-empty-rect','senat:amd:202','senat','43 rectifié ()','ameli:20','senat:2025:800','ppl24-661','séance','2026-07-07'),
      ('sn-non-rect','senat:amd:203','senat','1 bis','ameli:20','senat:2025:800','ppl24-661','séance','2026-07-07'),
      ('sn-accent','senat:amd:204','senat','I-508 (2ème foo)','ameli:20','senat:2025:800','ppl24-661','séance','2026-07-07');
  `);
  for (const query of ['I-508', 'I-508 (2ème Rect)', 'I-508 (2ème rect.)', 'I-508 (2e rect.)']) {
    const result = await runToolContract(searchAmendmentsTool, {
      text_id: 'PRJLANR5L17B3210',
      number: query,
    });
    expect.soft(result.structuredContent).toMatchObject({
      total: 1,
      items: [{ id: 'AMANR5L17PO838901B3210P1D1N000508', number: 'I-508 (2ème Rect)' }],
      selectors: { number: 'I-508' },
    });
    expect
      .soft(result.content[0])
      .toMatchObject({ text: expect.stringContaining('AMANR5L17PO838901B3210P1D1N000508') });
  }
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'PRJLANR5L17B3210',
        number: 'i-509 (1er rect.)',
      })
    ).structuredContent,
  ).toMatchObject({ total: 1, items: [{ id: 'AMANR5L17PO838901B3210P1D1N000509' }] });
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'PRJLANR5L17B3210',
        number: 'i-510 (3e rect)',
      })
    ).structuredContent,
  ).toMatchObject({ total: 1, items: [{ id: 'AMANR5L17PO838901B3210P1D1N000510' }] });
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'senat:2025:800',
        number: '42 rect. bis',
      })
    ).structuredContent,
  ).toMatchObject({ total: 1, items: [{ id: 'senat:amd:201' }] });
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'senat:2025:800',
        number: '43',
      })
    ).structuredContent,
  ).toMatchObject({ total: 0, items: [] });
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'senat:2025:800',
        number: '1',
      })
    ).structuredContent,
  ).toMatchObject({ total: 0, items: [] });
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        text_id: 'senat:2025:800',
        number: 'I-508 (2ème foo)',
      })
    ).structuredContent,
  ).toMatchObject({ total: 1, items: [{ id: 'senat:amd:204' }] });

  // Verify JS baseAmendmentNumber and SQLite amendmentNumberKey agree across every form.
  const samples = [
    'I-508',
    'I-508 (Rect)',
    'I-508 (rect.)',
    'I-508 (1er Rect)',
    'I-508 (1er rect.)',
    'I-508 (1ère Rect)',
    'I-508 (1re rect.)',
    'I-508 (2ème Rect)',
    'I-508 (2ÈME RECT)',
    'I-508 (2ème rect.)',
    'I-508 (2e rect.)',
    'I-508 (2e Rect)',
    'I-508 (12eme rect.)',
    'I-508 (0ème Rect)',
    'I-508 (2ème foo)',
    'é-5',
    'é-5 (2ème Rect)',
    '1 bis',
    'COM-19 rectifié (16)',
    'COM-19 rectifie (16)',
    'COM-19 RECTIFIÉ (16)',
    'COM-19 rectifié ()',
    'COM-19 rectifié (16a)',
    ...senatRevisionSuffixes.slice(1).map((s) => `II-9${s}`),
    ...senatRevisionSuffixes.slice(1).map((s) => `II-9${s.replace('rectifié', 'rect.')}`),
  ];
  await editToolSnapshot((db) => {
    const stmt = db.prepare<{ key: string }>(
      `SELECT (${amendmentNumberKey}) AS key FROM (SELECT ? AS number)`,
    );
    for (const sample of samples) {
      expect.soft(stmt.get(sample)?.key, sample).toBe(baseAmendmentNumber(sample));
    }
    // Verify expression index is used on v3 snapshot.
    const plan = db
      .prepare<{ detail: string }>(
        `EXPLAIN QUERY PLAN SELECT a.rowid FROM amendments a WHERE (${amendmentNumberKey})='I-508'`,
      )
      .all()
      .map((row) => row.detail)
      .join(' ');
    expect(plan).toContain('amendments_by_base_number');
  });

  // Also verify matching on an un-migrated v2 snapshot with stale v2 index expression.
  await updateFixture(`
    DROP INDEX amendments_by_base_number;
    CREATE INDEX amendments_by_base_number ON amendments((CASE WHEN instr(number,' ')>0 AND lower(substr(number,instr(number,' '))) IN (' (rect)') THEN upper(substr(number,1,instr(number,' ')-1)) ELSE upper(number) END),filing_date DESC,id);
  `);
  const onV2 = await runToolContract(searchAmendmentsTool, {
    text_id: 'PRJLANR5L17B3210',
    number: 'I-508 (2ème Rect)',
  });
  expect(onV2.structuredContent).toMatchObject({
    total: 1,
    items: [{ id: 'AMANR5L17PO838901B3210P1D1N000508' }],
    selectors: { number: 'I-508' },
  });

  // Verify linear-time normalization on adversarial inputs.
  for (const evil of [
    `I-508 ${'('.repeat(50_000)}`,
    `I-508 (${'9'.repeat(50_000)}`,
    `I-508 rectifié (${'0'.repeat(50_000)}x`,
    `I-508${' '.repeat(50_000)}rect.`,
    `I-508\n${'('.repeat(50_000)}`,
  ]) {
    expect(baseAmendmentNumber(evil).startsWith('I-508')).toBe(true);
  }
});

it('excludes superseded Sénat revisions from search while preserving detail, vote links, ties, and separate texts', async () => {
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,article,author_id,author,group_code,stage,filing_date,fate,raw_fate,official_url,detail) VALUES
      ('repro-1','senat:amd:1330395','senat','1 rectifié','ameli:107107','senat:2025:814','ppl24-661','Article 14','19545Y','Emmanuel CAPUS','RTLI','séance','2026-07-07','fell','Tombé','https://www.senat.fr/amendements/2025-2026/814/Amdt_1.html','{"num":"1","rev":"1","etaid":"9"}'),
      ('repro-3a','senat:amd:1330452','senat','3 rectifié','ameli:107107','senat:2025:814','ppl24-661','Article 14',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,'https://www.senat.fr/amendements/2025-2026/814/Amdt_3.html','{"num":"3","rev":"1","etaid":"7"}'),
      ('repro-3b','senat:amd:1330529','senat','3 rectifié bis','ameli:107107','senat:2025:814','ppl24-661','Article 14','18083K','Guillaume CHEVROLLIER','REPUBLICAINS','séance','2026-07-07','fell','Tombé','https://www.senat.fr/amendements/2025-2026/814/Amdt_3.html','{"num":"3","rev":"2","etaid":"9"}'),
      ('grp-0','senat:amd:2001','senat','II-929','ameli:107107','senat:2025:814','ppl24-661','Article 15',NULL,'Groupe SOC','SOC','séance','2026-07-01','withdrawn','Retiré',NULL,'{"num":"II-929","rev":"0","etaid":"9"}'),
      ('grp-1','senat:amd:2002','senat','II-929 rectifié','ameli:107107','senat:2025:814','ppl24-661','Article 15',NULL,'Groupe REP','REPUBLICAINS','séance','2026-07-08','adopted','Adopté',NULL,'{"num":"II-929","rev":"1","etaid":"9"}'),
      ('com-0','senat:amd:2010','senat','COM-29','ameli:107200','senat:2025:814','ppl24-661','Article 16',NULL,NULL,'SOC','commission','2026-07-01','adopted','Adopté',NULL,'{"num":"COM-29","rev":"0"}'),
      ('com-1','senat:amd:2011','senat','COM-29 rectifié','ameli:107200','senat:2025:814','ppl24-661','Article 16',NULL,NULL,'SOC','commission','2026-07-02','adopted','Adopté',NULL,'{"num":"COM-29","rev":"1"}'),
      ('com-2','senat:amd:2012','senat','COM-29 rectifié bis','ameli:107200','senat:2025:814','ppl24-661','Article 16',NULL,NULL,'SOC','commission','2026-07-03','adopted','Adopté',NULL,'{"num":"COM-29","rev":"2"}'),
      ('other-txt','senat:amd:2020','senat','3','ameli:107999','senat:2025:814','ppl24-661','Article 14',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,NULL,'{"num":"3","rev":"0","etaid":"7"}'),
      ('tie-a','senat:amd:2030','senat','55 rectifié bis','ameli:107300','senat:2025:815','ppl24-661','Article 17',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,NULL,'{"num":"55","rev":"2"}'),
      ('tie-b','senat:amd:2031','senat','55 rectifié bis','ameli:107300','senat:2025:815','ppl24-661','Article 17',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,NULL,'{"num":"55","rev":"2"}'),
      ('bad-rev','senat:amd:2040','senat','55','ameli:107300','senat:2025:815','ppl24-661','Article 17',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,NULL,'{"num":"55","rev":"abc"}'),
      ('null-rev','senat:amd:2041','senat','55','ameli:107300','senat:2025:815','ppl24-661','Article 17',NULL,NULL,NULL,'séance','2026-07-07',NULL,NULL,NULL,'{"num":"55","rev":null}');
    INSERT INTO amendment_articles(amendment_articles) VALUES('rebuild');
  `);

  async function assertExclusion(mode: 'v3-materialized') {
    const repro = await runToolContract(searchAmendmentsTool, {
      chamber: 'senat',
      text_id: 'senat:2025:814',
      article: 'article 14',
      stage: 'séance',
      from_date: '2026-07-07',
      to_date: '2026-07-07',
    });
    expect.soft(repro.structuredContent, mode).toMatchObject({
      total: 3, // 1330395, 1330529 (ameli:107107), plus 2020 (distinct text_id ameli:107999 with null author/fate)
      items: expect.arrayContaining([
        expect.objectContaining({ id: 'senat:amd:1330395' }),
        expect.objectContaining({ id: 'senat:amd:1330529' }),
        expect.objectContaining({ id: 'senat:amd:2020' }),
      ]),
    });
    expect(JSON.stringify(repro.structuredContent), mode).not.toContain('senat:amd:1330452');
    expect(JSON.stringify(repro.content), mode).not.toContain('senat:amd:1330452');

    // Number lookup returns only surviving versions per text_id (1330529 + distinct text 2020).
    const num3 = await runToolContract(searchAmendmentsTool, {
      chamber: 'senat',
      text_id: 'senat:2025:814',
      number: '3',
    });
    expect.soft(num3.structuredContent, mode).toMatchObject({
      total: 2,
      items: expect.arrayContaining([
        expect.objectContaining({ id: 'senat:amd:1330529' }),
        expect.objectContaining({ id: 'senat:amd:2020' }),
      ]),
    });

    // Superseded group-deposited row excluded even when date/group/fate filters match only the superseded row.
    const onlySuperseded = await runToolContract(searchAmendmentsTool, {
      chamber: 'senat',
      text_id: 'senat:2025:814',
      group: 'SOC',
      fate: 'withdrawn',
      from_date: '2026-07-01',
      to_date: '2026-07-01',
    });
    expect.soft(onlySuperseded.structuredContent, mode).toMatchObject({ total: 0, items: [] });

    // Superseded commission rows excluded; only latest rev 2 survives.
    const commission = await runToolContract(searchAmendmentsTool, {
      chamber: 'senat',
      text_id: 'senat:2025:814',
      stage: 'commission',
      number: 'COM-29',
    });
    expect.soft(commission.structuredContent, mode).toMatchObject({
      total: 1,
      items: [{ id: 'senat:amd:2012', number: 'COM-29 rectifié bis' }],
    });

    // Tied max revisions and non-numeric/null rev preserved.
    const ties = await runToolContract(searchAmendmentsTool, {
      chamber: 'senat',
      text_id: 'senat:2025:815',
      number: '55',
    });
    expect.soft(ties.structuredContent, mode).toMatchObject({
      total: 4,
      items: expect.arrayContaining([
        expect.objectContaining({ id: 'senat:amd:2030' }),
        expect.objectContaining({ id: 'senat:amd:2031' }),
        expect.objectContaining({ id: 'senat:amd:2040' }),
        expect.objectContaining({ id: 'senat:amd:2041' }),
      ]),
    });

    // Detail still resolves superseded old IDs.
    const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:1330452'] });
    expect(detail.structuredContent, mode).toMatchObject({
      items: [expect.objectContaining({ id: 'senat:amd:1330452', number: '3 rectifié' })],
      not_found: [],
    });
  }

  // 1) Materialized v3 snapshot path (WITHOUT ROWID table, no detail scan).
  await editToolSnapshot((db) => {
    rebuildSupersededAmendments(db);
    const plan = db
      .prepare<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT a.rowid FROM amendments a WHERE a.chamber='senat' AND a.public_text_id='senat:2025:814' AND NOT EXISTS (SELECT 1 FROM superseded_amendments WHERE superseded_amendments.id=a.id)",
      )
      .all()
      .map((row) => row.detail)
      .join(' ');
    expect(plan).toContain('SEARCH superseded_amendments USING PRIMARY KEY');
  });
  await assertExclusion('v3-materialized');

  // 2) Un-migrated v2 snapshot fallback (no superseded_amendments table).
  await updateFixture('DROP TABLE superseded_amendments');
  for (const chamber of ['senat', undefined] as const) {
    const legacy = await runToolContract(searchAmendmentsTool, {
      chamber,
      text_id: 'senat:2025:814',
      number: '3',
      limit: 101,
      offset: 4,
    });
    expect(legacy.structuredContent).toMatchObject({ total: 3, items: [], next_offset: null });
    expect(legacy.structuredContent).toHaveProperty(
      'notices',
      expect.arrayContaining([
        expect.stringContaining('mirror:top-up'),
        expect.stringContaining('reduced to 100'),
        expect.stringContaining('past the last match'),
      ]),
    );
    expect(JSON.stringify(legacy.content)).toContain('mirror:refresh');
    const page = await runToolContract(searchAmendmentsTool, {
      chamber,
      text_id: 'senat:2025:814',
      number: '3',
    });
    expect(page.structuredContent).toMatchObject({
      total: 3,
      items: expect.arrayContaining([expect.objectContaining({ id: 'senat:amd:1330452' })]),
    });
  }
  const assemblee = await runToolContract(searchAmendmentsTool, { chamber: 'assemblee' });
  expect(JSON.stringify(assemblee.content)).not.toContain('mirror:refresh');
  const empty = await runToolContract(searchAmendmentsTool, { text_id: 'senat:2025:9999' });
  expect(empty.structuredContent).toMatchObject({ total: 0, items: [] });
  expect(JSON.stringify(empty.content)).toContain('mirror:refresh');
});

it('keeps current detail and reciprocal vote links available', async () => {
  const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:13', 'senat:amd:14'] });
  expect(detail.structuredContent).toMatchObject({
    items: [
      { id: 'senat:amd:13', number: 'II-12 rectifié', votes: [{ id: 'scr2024-8' }] },
      { id: 'senat:amd:14', number: 'II-12 rectifié ter' },
    ],
  });
  expect(JSON.stringify(detail.content)).toContain('scr2024-8');
});

it('links a historical filing to its latest revision even on a legacy snapshot', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO amendments(key,id,chamber,number,text_id,detail) VALUES
        ('tie','senat:amd:17','senat','II-12 rectifié ter','ameli:1','{"rev":"3"}'),
        ('unknown','senat:amd:20','senat','II-12','ameli:1','{"rev":"unknown"}'),
        ('new-rev','senat:amd:22','senat','II-120 rectifié','ameli:3','{"rev":"1"}');
    `);
    rebuildSupersededAmendments(db);
  });
  for (const legacy of [false, true]) {
    if (legacy) await updateFixture('DROP TABLE superseded_amendments');
    const result = await runToolContract(getAmendmentTool, {
      ids: [
        'senat:amd:16',
        'senat:amd:15',
        'senat:amd:14',
        'senat:amd:12',
        'senat:amd:20',
        'AMANR5L17PO838901B3211P0D1N000643',
      ],
    });
    expect(result.structuredContent).toHaveProperty('items.0.superseded_by', 'senat:amd:22');
    expect(result.structuredContent).toHaveProperty('items.0.superseded', true);
    expect(result.structuredContent).not.toHaveProperty('items.1.superseded');
    expect(result.structuredContent).not.toHaveProperty('items.2.superseded');
    expect(result.structuredContent).toHaveProperty('items.3.superseded', true);
    expect(result.structuredContent).not.toHaveProperty('items.3.superseded_by');
    expect(result.structuredContent).not.toHaveProperty('items.4.superseded');
    expect(result.structuredContent).not.toHaveProperty('items.5.superseded');
    expect(JSON.stringify(result.content)).toContain('superseded_by');
  }
});

it('decodes only equivalent HTML text in detail and search', async () => {
  const source =
    '<div data-note="&eacute;"><p title=x&#32;y>Alin&#233;a&nbsp;6, l&#8217;&#233;tablissement, &lt;&#60;&#x3C;&quot;&#34;&gt;&apos;&amp; &not&#105;n; <span>&eacute;&NotEqualTilde;</span></p><!-- &eacute; --><script>&eacute;</script></div>';
  const expected =
    '<div data-note="&eacute;"><p title=x&#32;y>Alinéa\u00a06, l’établissement, &lt;&#60;&#x3C;&quot;&#34;&gt;&apos;&amp; ¬in; <span>é≂̸</span></p><!-- &eacute; --><script>&eacute;</script></div>';
  await editToolSnapshot((db) =>
    db
      .prepare('UPDATE amendments SET dispositif=?,expose=? WHERE id=?')
      .run(source, source, 'senat:amd:14'),
  );
  const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:14'] });
  const search = await runToolContract(searchAmendmentsTool, {
    chamber: 'senat',
    text_id: 'senat:2024:100',
    stage: 'séance',
    number: 'II-12',
    include_text: true,
  });
  for (const result of [detail, search]) {
    expect(result.structuredContent).toMatchObject({
      items: [{ dispositif: expected, expose: expected }],
    });
    const block = result.content[0];
    if (block?.type !== 'text') throw new Error('Expected text content.');
    expect(block.text).toContain(JSON.stringify(expected));
  }
});

it('leaves scripting-enabled noscript and double-escaped script intact', async () => {
  const raw =
    '<template><style>&eacute;</style><NOSCRIPT>&eacute;</NOSCRIPT></template><noscript>&eacute;</noscript><script><!--<script></script>&eacute;</script>';
  const source = `<p>&eacute;</p>${raw}<p>&#233;</p>`;
  const expected = `<p>é</p>${raw}<p>é</p>`;
  const unclosed = '<noscript>&eacute;';
  await editToolSnapshot((db) =>
    db
      .prepare('UPDATE amendments SET dispositif=?,expose=? WHERE id=?')
      .run(source, `<p>&eacute;</p>${unclosed}`, 'senat:amd:14'),
  );
  const result = await runToolContract(getAmendmentTool, { ids: ['senat:amd:14'] });
  expect(result.structuredContent).toMatchObject({
    items: [{ dispositif: expected, expose: `<p>é</p>${unclosed}` }],
  });
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected text content.');
  expect(block.text).toContain(JSON.stringify(expected));
});

it('characterizes existing valid dossier and text identifier transformations', async () => {
  await editToolSnapshot((db) => {
    for (const [input, expected] of [
      ['pjl25-122', 'pjl25-122'],
      ['PJL25-122', 'pjl25-122'],
      ['ppl25-324', 'ppl25-324'],
      ['plfss2026', 'plfss2026'],
      ['pjlf2007', 'pjlf2007'],
      ['parquet', 'parquet'],
      ['PARQUET', 'parquet'],
      ['s81820347', 's81820347'],
      ['p96-317', 'p96-317'],
      ['DLR5L17N10', 'DLR5L17N10'],
      ['dlr5l17n10', 'DLR5L17N10'],
      ['https://www.senat.fr/dossier-legislatif/PJL24-100.html', 'pjl24-100'],
      ['https://www.assemblee-nationale.fr/dyn/17/dossiers/DLR5L17N10', 'DLR5L17N10'],
      ['https://www.assemblee-nationale.fr/dyn/17/dossiers/protection-forets', 'DLR5L17N10'],
      ['https://www.assemblee-nationale.fr/17/dossiers/protection-forets.asp', 'DLR5L17N10'],
    ] as const) {
      expect.soft(dossierId(db, input), input).toBe(expected);
    }
  });
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,public_text_id,dossier_id,stage,filing_date) VALUES
      ('pad-an-1','AMANR5L17PO838901B0001P0D1N000001','assemblee','1','PIONANR5L17B0001','DLR5L17N10','séance','2025-02-01'),
      ('pad-an-2','AMANR5L17PO838901BTC0034P0D1N000002','assemblee','2','PIONSNR5S479BTC0034','DLR5L17N10','commission','2025-02-01');
  `);
  for (const [text_id, id] of [
    ['PIONANR5L17B0001', 'AMANR5L17PO838901B0001P0D1N000001'],
    ['pionanr5l17b0001', 'AMANR5L17PO838901B0001P0D1N000001'],
  ] as const) {
    const res = await runToolContract(searchAmendmentsTool, { text_id });
    expect.soft(res.structuredContent, text_id).toMatchObject({
      total: 1,
      items: [{ id, public_text_id: text_id.toUpperCase() }],
      selectors: { text_id: text_id.toUpperCase() },
    });
  }
  // The Assemblée's SNR UID for a Sénat text carries no stored amendment, even when a row says so.
  const snrText = await runToolContract(searchAmendmentsTool, { text_id: 'PIONSNR5S479BTC0034' });
  expect(snrText.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_selector' } },
  });
  const unknownDossier = await runToolContract(getDossierTool, { id: 'pjl24-999', sections: [] });
  expect(unknownDossier.structuredContent).toMatchObject({ found: false, dossier: null });
  const unknownText = await runToolContract(searchAmendmentsTool, { text_id: 'senat:2025:99999' });
  expect(unknownText.structuredContent).toMatchObject({ total: 0, items: [] });
  for (const badInput of [
    { session: '2024' },
    { text_number: '100' },
    { text_id: 'senat:2024:100', session: '2024', text_number: '100' },
    { session: '2024-2026', text_number: '100' },
    { session: '2024', text_number: '34a' },
  ]) {
    const res = await runToolContract(searchAmendmentsTool, badInput);
    expect.soft(res.isError, JSON.stringify(badInput)).toBe(true);
    expect
      .soft(res.structuredContent, JSON.stringify(badInput))
      .toMatchObject({ error: { data: { reason: 'invalid_selector' } } });
  }
});

it('normalizes leading zeros in Sénat text_id and session/text_number while preserving Assemblée UIDs', async () => {
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,group_code,stage,filing_date,detail) VALUES
      ('pad-sn-1','senat:amd:1296743','senat','178 rectifié bis','ameli:106662','senat:2025:34','ppl23-263','UCI','séance','2025-11-01','{"num":"178","rev":"2","group_name":"Groupe Union Centriste et Indépendants"}');
  `);
  await editToolSnapshot(rebuildAmendmentGroupSpans);
  const canonical = await runToolContract(searchAmendmentsTool, {
    text_id: 'senat:2025:34',
    group: 'UC',
    facets: ['stage', 'group_code'],
  });
  expect(canonical.structuredContent).toMatchObject({
    total: 1,
    next_offset: null,
    items: [{ id: 'senat:amd:1296743', public_text_id: 'senat:2025:34' }],
    facets: {
      stage: [{ value: 'séance', count: 1 }],
      group_code: [{ value: 'UC', count: 1 }],
    },
    selectors: { text_id: 'senat:2025:34' },
  });
  for (const input of [
    { session: '2025', text_number: '034' },
    { session: '2025-2026', text_number: '0034' },
    { text_id: 'senat:2025:034' },
    { text_id: 'SENAT:2025:0034' },
  ]) {
    const res = await runToolContract(searchAmendmentsTool, {
      ...input,
      group: 'UC',
      facets: ['stage', 'group_code'],
    });
    expect.soft(res.structuredContent, JSON.stringify(input)).toMatchObject({
      total: 1,
      next_offset: null,
      items: [{ id: 'senat:amd:1296743', public_text_id: 'senat:2025:34' }],
      facets: {
        stage: [{ value: 'séance', count: 1 }],
        group_code: [{ value: 'UC', count: 1 }],
      },
      selectors: {
        text_id: 'senat:2025:34',
        ...('text_number' in input ? { session: '2025', text_number: '34' } : undefined),
      },
    });
    const renderedText = res.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    expect.soft(renderedText, JSON.stringify(input)).toContain('"text_id":"senat:2025:34"');
    if ('text_number' in input) {
      expect.soft(renderedText, JSON.stringify(input)).toContain('"text_number":"34"');
    }
  }
  for (const [input, expectedSelectors] of [
    [
      { session: '2025', text_number: '0' },
      { session: '2025', text_number: '0', text_id: 'senat:2025:0' },
    ],
    [
      { session: '2025', text_number: '000' },
      { session: '2025', text_number: '0', text_id: 'senat:2025:0' },
    ],
    [{ text_id: 'senat:2025:000' }, { text_id: 'senat:2025:0' }],
  ] as const) {
    const res = await runToolContract(searchAmendmentsTool, input);
    expect.soft(res.isError, JSON.stringify(input)).toBeFalsy();
    expect.soft(res.structuredContent, JSON.stringify(input)).toMatchObject({
      total: 0,
      items: [],
      selectors: expectedSelectors,
    });
  }
});

it('rejects wrong-family IDs and senat:tas: in dossier and text selectors with family-specific recovery', async () => {
  for (const [text_id, hintPart] of [
    ['DLR5L17N51670', 'dossier_id'],
    ['dlr5l17n51670', 'frparl_get_dossier'],
    ['PA842125', 'author_id'],
    ['12345A', 'author_id'],
    ['1234A5', 'frparl_get_member'],
    ['VTANR5L17V489', 'frparl_get_vote'],
    ['scr2006-64', 'frparl_get_vote'],
    ['AMANR5L17PO838901BTC2915P0D1N001064', 'frparl_get_amendment'],
    ['senat:amd:1337609', 'frparl_get_amendment'],
    ['senat:tas:2025:122', 'senat:YYYY:'],
    ['SENAT:TAS:2025:0122', 'frparl_get_dossier'],
  ] as const) {
    const res = await runToolContract(searchAmendmentsTool, { text_id });
    expect.soft(res.isError, text_id).toBe(true);
    expect.soft(res.structuredContent, text_id).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_selector', recovery: { hint: expect.stringContaining(hintPart) } },
      },
    });
    expect.soft(JSON.stringify(res.content), text_id).toContain(hintPart);
  }
  for (const [badDossier, hintPart] of [
    ['PA842125', 'frparl_get_member'],
    ['12345A', 'frparl_get_member'],
    ['1234A5', 'frparl_get_member'],
    ['VTANR5L17V489', 'frparl_get_vote'],
    ['scr2006-64', 'frparl_get_vote'],
    ['AMANR5L17PO838901BTC2915P0D1N001064', 'frparl_get_amendment'],
    ['senat:amd:1337609', 'frparl_get_amendment'],
    ['senat:2025:122', 'text_id'],
    ['senat:tas:2025:122', 'text_id'],
    ['PRJLANR5L17B3211', 'text_id'],
  ] as const) {
    for (const [label, res] of [
      [
        'search_amendments',
        await runToolContract(searchAmendmentsTool, { dossier_id: badDossier }),
      ],
      ['search_votes', await runToolContract(searchVotesTool, { dossier_id: badDossier })],
      ['get_dossier', await runToolContract(getDossierTool, { id: badDossier, sections: [] })],
    ] as const) {
      expect.soft(res.isError, `${label}:${badDossier}`).toBe(true);
      expect.soft(res.structuredContent, `${label}:${badDossier}`).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'invalid_selector',
            recovery: { hint: expect.stringContaining(hintPart) },
          },
        },
      });
      expect.soft(JSON.stringify(res.content), `${label}:${badDossier}`).toContain(hintPart);
    }
  }
  // Keep tools/list JSON schemas free of regex patterns on dossier and text ID fields.
  const searchAmendmentsSchema = z.toJSONSchema(searchAmendmentsTool.input);
  const searchVotesSchema = z.toJSONSchema(searchVotesTool.input);
  const getDossierSchema = z.toJSONSchema(getDossierTool.input);
  expect(searchAmendmentsSchema.properties?.text_id).not.toHaveProperty('pattern');
  expect(searchAmendmentsSchema.properties?.dossier_id).not.toHaveProperty('pattern');
  expect(searchVotesSchema.properties?.dossier_id).not.toHaveProperty('pattern');
  expect(getDossierSchema.properties?.id).not.toHaveProperty('pattern');
  // Linear-time behavior on long inputs.
  const longBad = await runToolContract(searchAmendmentsTool, { text_id: 'A'.repeat(50_000) });
  expect(longBad.isError).toBe(true);
  const longZeros = await runToolContract(searchAmendmentsTool, {
    text_id: `senat:2025:${'0'.repeat(50_000)}34`,
  });
  expect(longZeros.structuredContent).toMatchObject({ selectors: { text_id: 'senat:2025:34' } });
});

it('characterizes the text and dossier forms that amendments are stored under', async () => {
  await updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,public_text_id,dossier_id,stage,filing_date) VALUES
      ('pnre-an','AMANR5L17PO838901BTC1376P0D1N000001','assemblee','1','PNREANR5L17BTC1376','DLR5L17N10','commission','2025-02-01'),
      ('ppl-sn','senat:amd:661','senat','1','senat:2024:661','ppl24-661','séance','2025-06-01');
  `);
  for (const [text_id, echo, total] of [
    ['PrjlAnr5L17B3211', 'PRJLANR5L17B3211', 1],
    ['PNREANR5L17BTC1376', 'PNREANR5L17BTC1376', 1],
    ['pnreanr5l17btc1376', 'PNREANR5L17BTC1376', 1],
    ['senat:2024:0661', 'senat:2024:661', 1],
    ['MIONANR5L17-N11', 'MIONANR5L17-N11', 0],
    ['RAPPANR5L17B2915', 'RAPPANR5L17B2915', 0],
    ['senat:2025:99999', 'senat:2025:99999', 0],
  ] as const) {
    const res = await runToolContract(searchAmendmentsTool, { text_id });
    expect.soft(res.isError, text_id).toBeFalsy();
    expect
      .soft(res.structuredContent, text_id)
      .toMatchObject({ total, selectors: { text_id: echo } });
    expect.soft(JSON.stringify(res.content), text_id).toContain(`\\"text_id\\":\\"${echo}\\"`);
  }
  await editToolSnapshot((db) => {
    for (const [input, expected] of [
      ['ppl24-661', 'ppl24-661'],
      ['PPL24-661', 'ppl24-661'],
      ['pjlf2026', 'pjlf2026'],
      ['ppl25-265', 'ppl25-265'],
      ['https://www.senat.fr/dossier-legislatif/ppl24-661.html', 'ppl24-661'],
    ] as const) {
      expect.soft(dossierId(db, input), input).toBe(expected);
    }
  });
  const signet = await runToolContract(searchAmendmentsTool, { dossier_id: 'PPL24-661' });
  expect(signet.structuredContent).toMatchObject({
    total: 1,
    items: [{ id: 'senat:amd:661' }],
    selectors: { dossier_id: 'ppl24-661' },
  });
});

it('rejects signets, Sénat text file names and SNR UIDs in text_id, and document UIDs as dossiers', async () => {
  const hintOf = (res: { structuredContent?: unknown }) =>
    (res.structuredContent as { error?: { data?: { recovery?: { hint?: string } } } }).error?.data
      ?.recovery?.hint;
  for (const [text_id, hintParts] of [
    ['ppl24-661', ['dossier_id', 'senat:YYYY:']],
    ['PPL24-661', ['dossier_id', 'senat:YYYY:']],
    ['pjlf2026', ['dossier_id', 'senat:YYYY:']],
    ['s81820347', ['dossier_id', 'senat:YYYY:']],
    ['p96-317', ['dossier_id', 'senat:YYYY:']],
    ['ppl25-265', ['dossier_id', 'senat:YYYY:']],
    ['PIONSNR5S479B0814', ['frparl_get_dossier', 'same number']],
    ['PIONSNR5S479BTC0034', ['frparl_get_dossier', 'same number']],
    ['pionsnr5s459b0661', ['frparl_get_dossier', 'same number']],
    ['RAPPSNR5S479B0264', ['frparl_get_dossier', 'same number']],
    // Neither a document UID nor a signet: the syntax guide.
    ['PIONANR5L17B0001!', ['topic identifiers']],
    ['ppl24-661.html', ['topic identifiers']],
    ['senat:2025:abc', ['topic identifiers']],
  ] as const) {
    const res = await runToolContract(searchAmendmentsTool, { text_id });
    expect.soft(res.isError, text_id).toBe(true);
    expect.soft(res.structuredContent, text_id).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_selector' } },
    });
    for (const part of hintParts) {
      expect.soft(hintOf(res), text_id).toContain(part);
      expect.soft(JSON.stringify(res.content), text_id).toContain(part);
    }
  }
  // One pattern covers every document prefix, in either chamber's form, at the shared seam.
  await editToolSnapshot((db) => {
    for (const value of [
      'PNREANR5L17BTC1376',
      'pnreanr5l17btc1376',
      'ACINANR5L17B2236',
      'AVCEANR5L16B0639',
      'LETTANR5L17B0001',
      'ALCNANR5L17B0001',
      'PIONSNR5S479B0814',
      'XYZANR9',
    ]) {
      let thrown: unknown;
      try {
        dossierId(db, value);
      } catch (error) {
        thrown = error;
      }
      expect.soft(thrown, value).toMatchObject({
        data: {
          reason: 'invalid_selector',
          recovery: { hint: expect.stringContaining('text_id') },
        },
      });
    }
  });
  for (const badDossier of ['PNREANR5L17BTC1376', 'ACINANR5L17B2236', 'AVCEANR5L16B0639']) {
    for (const [label, res] of [
      [
        'search_amendments',
        await runToolContract(searchAmendmentsTool, { dossier_id: badDossier }),
      ],
      ['search_votes', await runToolContract(searchVotesTool, { dossier_id: badDossier })],
      ['get_dossier', await runToolContract(getDossierTool, { id: badDossier, sections: [] })],
    ] as const) {
      expect.soft(res.isError, `${label}:${badDossier}`).toBe(true);
      expect.soft(res.structuredContent, `${label}:${badDossier}`).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'invalid_selector',
            recovery: { hint: expect.stringContaining('text_id') },
          },
        },
      });
      expect.soft(JSON.stringify(res.content), `${label}:${badDossier}`).toContain('text_id');
    }
  }
});

it('words text_id rejections so their recovery holds for every input the branch catches', async () => {
  const errorOf = (res: { structuredContent?: unknown }) =>
    (
      res.structuredContent as {
        error?: { message?: string; data?: { recovery?: { hint?: string } } };
      }
    ).error;
  // A Sénat file name maps to its senat:YYYY:<number> ID; dossier_id would search a dossier, not this text.
  const fileName = errorOf(await runToolContract(searchAmendmentsTool, { text_id: 'ppl25-265' }));
  expect(fileName?.data?.recovery?.hint).toContain('senat:2025:265');
  // Any letter-led word reaches the signet branch, so its message must not claim the input is a signet.
  for (const text_id of ['depenses_soutien_aeroports', 'A'.repeat(40)]) {
    const error = errorOf(await runToolContract(searchAmendmentsTool, { text_id }));
    expect.soft(error?.message, text_id).not.toContain('not a dossier signet');
  }
  // Reports and adopted texts have no same-number senat:YYYY:<number> text to switch to.
  for (const text_id of ['RAPPSNR5S479B0264', 'PIONSNR5S459BTA0143']) {
    const hint = errorOf(await runToolContract(searchAmendmentsTool, { text_id }))?.data?.recovery
      ?.hint;
    expect.soft(hint, text_id).toContain('senat:tas:');
    expect.soft(hint, text_id).toContain('deposited or commission');
    expect.soft(hint, text_id).toContain('dossier_id');
  }
});

it('accepts the digit-led Sénat dossier signet search returns and still rejects bare numbers', async () => {
  await editToolSnapshot((db) => {
    for (const [input, expected] of [
      ['99-1124', '99-1124'],
      ['https://www.senat.fr/dossier-legislatif/99-1124.html', '99-1124'],
    ] as const) {
      expect.soft(dossierId(db, input), input).toBe(expected);
    }
    for (const value of ['1124', '991124', '99-', '0000070001']) {
      let thrown: unknown;
      try {
        dossierId(db, value);
      } catch (error) {
        thrown = error;
      }
      expect.soft(thrown, value).toMatchObject({ data: { reason: 'invalid_selector' } });
    }
  });
  const res = await runToolContract(searchAmendmentsTool, { dossier_id: '99-1124' });
  expect(res.isError).toBeFalsy();
  expect(res.structuredContent).toMatchObject({ total: 0, selectors: { dossier_id: '99-1124' } });
});

/** Assemblée filings on one text plus a Sénat filing, with PA10 and 12345A bridged as one person. */
const roleIds = {
  led: 'AMANR5L17PO838901B0500P0D1N000001',
  cosignedTwice: 'AMANR5L17PO838901B0500P0D1N000002',
  unattributed: 'AMANR5L17PO838901B0500P0D1N000003',
  unrelated: 'AMANR5L17PO838901B0500P0D1N000004',
  ledInSenat: 'senat:amd:900',
  cosignedInSenat: 'senat:amd:7',
} as const;

function insertRoleFixture() {
  return updateFixture(`
    INSERT INTO amendments(key,id,chamber,number,public_text_id,dossier_id,author_id,author,stage,filing_date,fate) VALUES
      ('role-1','${roleIds.led}','assemblee','1','PIONANR5L17B0500','DLR5L17N10','PA10','Émile Anaïs','séance','2025-03-04','adopted'),
      ('role-2','${roleIds.cosignedTwice}','assemblee','2','PIONANR5L17B0500','DLR5L17N10','PA20','Rose Exemple','séance','2025-03-03','adopted'),
      ('role-3','${roleIds.unattributed}','assemblee','3','PIONANR5L17B0500','DLR5L17N10',NULL,'Gouvernement','séance','2025-03-02','rejected'),
      ('role-4','${roleIds.unrelated}','assemblee','4','PIONANR5L17B0500','DLR5L17N10','PA21','Jean Exemple','séance','2025-03-01','rejected');
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,author_id,stage,filing_date,fate) VALUES
      ('role-sn','${roleIds.ledInSenat}','senat','900','ameli:900','senat:2024:100','pjl24-100','12345A','séance','2025-03-05','adopted');
    INSERT INTO amendment_signers(source_id,revision,amendment_id,chamber,ordinal,member_id,name,role) VALUES
      ('fixture','v1','${roleIds.led}','assemblee',0,'PA10','Émile Anaïs','Député'),
      ('fixture','v1','${roleIds.led}','assemblee',1,'PA20','Rose Exemple','cosigner'),
      ('fixture','v1','${roleIds.cosignedTwice}','assemblee',0,'PA20','Rose Exemple','Député'),
      ('fixture','v1','${roleIds.cosignedTwice}','assemblee',1,'PA10','Émile Anaïs','cosigner'),
      ('fixture','v1','${roleIds.cosignedTwice}','assemblee',5,'PA10','Émile Anaïs','cosigner'),
      ('fixture','v1','${roleIds.unattributed}','assemblee',0,NULL,'Gouvernement','Gouvernement'),
      ('fixture','v1','${roleIds.unattributed}','assemblee',1,'PA10','Émile Anaïs','cosigner'),
      ('fixture','v1','${roleIds.unrelated}','assemblee',0,'PA21','Jean Exemple','Député'),
      ('fixture','v1','${roleIds.unrelated}','assemblee',1,'PA20','Rose Exemple','cosigner'),
      ('fixture','v1','${roleIds.ledInSenat}','senat',0,'12345A','Émile Anaïs','author');
  `);
}

const itemIds = (res: { structuredContent?: unknown }) =>
  ((res.structuredContent as { items?: { id: string }[] }).items ?? []).map((item) => item.id);

it('characterizes author_id across linked identities, unattributed filings and repeated signers', async () => {
  await insertRoleFixture();
  const everyFiling = [
    roleIds.ledInSenat,
    roleIds.led,
    roleIds.cosignedTwice,
    roleIds.unattributed,
    roleIds.cosignedInSenat,
  ];
  for (const author_id of ['PA10', '12345A']) {
    const res = await runToolContract(searchAmendmentsTool, {
      author_id,
      facets: ['chamber', 'fate'],
    });
    expect.soft(res.structuredContent, author_id).toMatchObject({ total: 5, next_offset: null });
    expect.soft(itemIds(res), author_id).toEqual(everyFiling);
    const facets = (res.structuredContent as { facets: Record<string, unknown[]> }).facets;
    expect.soft(facets.chamber, author_id).toEqual(
      expect.arrayContaining([
        { value: 'assemblee', count: 3 },
        { value: 'senat', count: 2 },
      ]),
    );
  }
  const plain = await runToolContract(searchAmendmentsTool, { author_id: 'PA20' });
  expect(plain.structuredContent).toMatchObject({ total: 3 });
  expect(itemIds(plain)).toEqual([roleIds.led, roleIds.cosignedTwice, roleIds.unrelated]);
});

it('splits author_id into lead and cosigner filings before counting, paging and facets', async () => {
  await insertRoleFixture();
  for (const [author_id, echo] of [
    ['PA10', 'PA10'],
    ['12345A', '12345A'],
    [memberUrl, '12345A'],
  ] as const) {
    const combined = await runToolContract(searchAmendmentsTool, { author_id });
    const lead = await runToolContract(searchAmendmentsTool, { author_id, author_role: 'lead' });
    const cosigner = await runToolContract(searchAmendmentsTool, {
      author_id,
      author_role: 'cosigner',
    });
    expect.soft(lead.structuredContent, author_id).toMatchObject({
      total: 2,
      selectors: { author_id: echo, author_role: 'lead' },
    });
    expect.soft(itemIds(lead), author_id).toEqual([roleIds.ledInSenat, roleIds.led]);
    // The unattributed filing and the repeated signer count once, as cosigned.
    expect
      .soft(itemIds(cosigner), author_id)
      .toEqual([roleIds.cosignedTwice, roleIds.unattributed, roleIds.cosignedInSenat]);
    const totals = [combined, lead, cosigner].map(
      (res) => (res.structuredContent as { total: number }).total,
    );
    expect.soft(totals, author_id).toEqual([5, 2, 3]);
    expect
      .soft(JSON.stringify(cosigner.content), author_id)
      .toContain('\\"author_role\\":\\"cosigner\\"');
    expect.soft(JSON.stringify(cosigner.content), author_id).toContain(roleIds.unattributed);
  }
  const otherMember = await Promise.all(
    (['lead', 'cosigner'] as const).map((author_role) =>
      runToolContract(searchAmendmentsTool, { author_id: 'PA20', author_role }),
    ),
  );
  expect(otherMember.map(itemIds)).toEqual([
    [roleIds.cosignedTwice],
    [roleIds.led, roleIds.unrelated],
  ]);

  // Facets partition the role-filtered set, not the combined one.
  const leadFacets = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    author_role: 'lead',
    facets: ['chamber', 'fate'],
  });
  expect(leadFacets.structuredContent).toMatchObject({
    total: 2,
    facets: {
      chamber: [
        { value: 'assemblee', count: 1 },
        { value: 'senat', count: 1 },
      ],
      fate: [{ value: 'adopted', count: 2 }],
    },
  });
  const cosignerFacets = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    author_role: 'cosigner',
    facets: ['chamber'],
  });
  expect(cosignerFacets.structuredContent).toMatchObject({
    total: 3,
    facets: {
      chamber: [
        { value: 'assemblee', count: 2 },
        { value: 'senat', count: 1 },
      ],
    },
  });
  expect(JSON.stringify(cosignerFacets.content)).toContain('\\"count\\":2');

  // Pages walk the role-filtered set: first, last and past the end, plus the number selector path.
  const pageOf = (offset: number) =>
    runToolContract(searchAmendmentsTool, {
      author_id: 'PA10',
      author_role: 'cosigner',
      limit: 1,
      offset,
    });
  const [first, last, past] = await Promise.all([pageOf(0), pageOf(2), pageOf(3)]);
  expect(first.structuredContent).toMatchObject({ total: 3, next_offset: 1 });
  expect(itemIds(first)).toEqual([roleIds.cosignedTwice]);
  expect(last.structuredContent).toMatchObject({ total: 3, next_offset: null });
  expect(itemIds(last)).toEqual([roleIds.cosignedInSenat]);
  expect(past.structuredContent).toMatchObject({
    total: 3,
    items: [],
    notices: expect.arrayContaining([expect.stringContaining('past the last match')]),
  });
  const byNumber = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    author_role: 'cosigner',
    number: '2',
    text_id: 'PIONANR5L17B0500',
  });
  expect(itemIds(byNumber)).toEqual([roleIds.cosignedTwice]);
  const capped = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    author_role: 'lead',
    limit: 150,
  });
  expect(capped.structuredContent).toMatchObject({
    total: 2,
    effective_limit: 100,
    notices: expect.arrayContaining(['Requested limit 150 was reduced to 100.']),
  });
});

it('suggests omitting author_role on an empty page only when it was set', async () => {
  await insertRoleFixture();
  const emptyWithRole = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA21',
    author_role: 'cosigner',
  });
  expect(emptyWithRole.structuredContent).toMatchObject({
    total: 0,
    items: [],
    selectors: { author_id: 'PA21', author_role: 'cosigner' },
    notices: [expect.stringContaining('Omit author_role')],
  });
  expect(JSON.stringify(emptyWithRole.content)).toContain('Omit author_role');
  const leadOnly = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA21',
    author_role: 'lead',
  });
  expect(itemIds(leadOnly)).toEqual([roleIds.unrelated]);
  expect((leadOnly.structuredContent as { notices: string[] }).notices).toEqual([]);
  const emptyWithoutRole = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA21',
    text_id: 'RAPPANR5L17B2915',
  });
  expect(emptyWithoutRole.structuredContent).toMatchObject({ total: 0 });
  expect(JSON.stringify(emptyWithoutRole.structuredContent)).not.toContain('author_role');
});

it('rejects author_role without a member ID, with a hint that repairs the same call', async () => {
  await insertRoleFixture();
  for (const call of [
    { author_role: 'lead' },
    { author_role: 'lead', author_id: '' },
    { author_role: 'cosigner', author_id: '   ' },
    { author_role: 'cosigner', text_id: 'PIONANR5L17B0500' },
  ] as const) {
    const label = JSON.stringify(call);
    const res = await runToolContract(searchAmendmentsTool, call);
    expect.soft(res.isError, label).toBe(true);
    expect.soft(res.structuredContent, label).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'invalid_selector',
          recovery: { hint: expect.stringMatching(/author_id.*omit author_role/) },
        },
      },
    });
    expect.soft(JSON.stringify(res.content), label).toContain('omit author_role');
    // Either repair the hint names succeeds from this exact call.
    const withMember = await runToolContract(searchAmendmentsTool, { ...call, author_id: 'PA10' });
    expect.soft(withMember.isError, label).toBeFalsy();
    const { author_role: _role, ...withoutRole } = call;
    const omitted = await runToolContract(searchAmendmentsTool, withoutRole);
    expect.soft(omitted.isError, label).toBeFalsy();
  }
  // A blank role behaves like the server's other optional enums.
  const blankRole = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    author_role: '' as 'lead',
  });
  const blankStage = await runToolContract(searchAmendmentsTool, {
    author_id: 'PA10',
    stage: '' as 'commission',
  });
  expect(blankRole.isError).toBe(blankStage.isError);
  expect(
    (
      await runToolContract(searchAmendmentsTool, {
        author_id: 'PA10',
        author_role: 'author' as 'lead',
      })
    ).structuredContent,
  ).toMatchObject({ error: { data: { reason: 'invalid_arguments' } } });
});

it('projects frparl_get_amendment sections, skips unselected columns, and preserves continuation args', async () => {
  const detailUrl = 'https://www.senat.fr/amendements/detail-only-link.html';
  await updateFixture(`
    UPDATE amendments
      SET official_url='https://www.senat.fr/amendements/2024-2025/100/Amdt_I-7.html',
          detail='{"signataires":{"auteur":"raw"},"corps":{"extra":"raw"},"pdf_url":"${detailUrl}"}'
      WHERE id='senat:amd:7';
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,stage,filing_date,detail) VALUES
      ('sup-new','senat:amd:22','senat','II-120 rectifié','ameli:3','senat:2024:100','pjl24-100','séance','2025-01-31','{"num":"II-120","rev":"1"}');
  `);
  await editToolSnapshot(rebuildSupersededAmendments);

  const votesOnly = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:7'],
    sections: ['votes'],
  });
  expect(votesOnly.isError).toBeFalsy();
  const votesItem = (votesOnly.structuredContent as { items: Record<string, unknown>[] }).items[0];
  expect(votesItem).toBeDefined();
  expect(Object.keys(votesItem ?? {}).sort()).toEqual([
    'article',
    'author',
    'author_id',
    'chamber',
    'cosigner_count',
    'dossier_id',
    'fate',
    'filing_date',
    'group_code',
    'id',
    'number',
    'official_url',
    'public_text_id',
    'raw_fate',
    'stage',
    'text_id',
    'votes',
  ]);
  expect(votesItem?.votes).toEqual([expect.objectContaining({ id: 'scr2024-7' })]);
  const votesBlock = votesOnly.content[0];
  if (votesBlock?.type !== 'text') throw new Error('Expected text content.');
  const votesJson = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/.exec(votesBlock.text)?.[2];
  if (!votesJson) throw new Error('Expected fenced JSON.');
  const { notice: _vNotice, ...votesDomain } = votesOnly.structuredContent as Record<
    string,
    unknown
  >;
  expect(JSON.parse(votesJson)).toEqual(votesDomain);
  expect(votesBlock.text).toContain('https://www.senat.fr/scrutin-public/2024/scr2024-7.html');
  expect(votesBlock.text).not.toContain(detailUrl);
  expect(votesBlock.text).not.toContain('signataires');

  const textOnly = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:7'],
    sections: ['text', 'text'],
  });
  expect(textOnly.isError).toBeFalsy();
  const textItem = (textOnly.structuredContent as { items: Record<string, unknown>[] }).items[0];
  expect(textItem).toMatchObject({
    id: 'senat:amd:7',
    dispositif: expect.stringContaining('Protection des forêts'),
    expose: 'Motif des forêts',
  });
  expect(textItem).not.toHaveProperty('signers');
  expect(textItem).not.toHaveProperty('relations');
  expect(textItem).not.toHaveProperty('votes');
  expect(textItem).not.toHaveProperty('signataires');
  expect(textItem).not.toHaveProperty('pdf_url');
  expect(JSON.stringify(textOnly.content)).not.toContain('scr2024-7');
  expect(JSON.stringify(textOnly.content)).not.toContain(detailUrl);

  // Requested empty collections stay present; sections: [] retains base + supersession markers.
  const emptyCollections = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:16'],
    sections: ['signers', 'relations', 'votes'],
  });
  expect(emptyCollections.structuredContent).toMatchObject({
    items: [
      {
        id: 'senat:amd:16',
        superseded: true,
        superseded_by: 'senat:amd:22',
        signers: [],
        relations: [],
        votes: [],
      },
    ],
  });
  const baseOnly = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:16'],
    sections: [],
  });
  const baseItem = (baseOnly.structuredContent as { items: Record<string, unknown>[] }).items[0];
  expect(baseItem).toMatchObject({
    id: 'senat:amd:16',
    superseded: true,
    superseded_by: 'senat:amd:22',
  });
  for (const omitted of ['dispositif', 'expose', 'signers', 'relations', 'votes', 'num', 'rev']) {
    expect(baseItem).not.toHaveProperty(omitted);
  }

  // Continuation preserves sections (including empty array and deduplicated list), and omits when unset.
  const eleven = Array.from({ length: 11 }, (_, i) => `senat:amd:${i + 1}`);
  const contWithSections = await runToolContract(getAmendmentTool, {
    ids: eleven,
    sections: ['votes', 'votes'],
  });
  expect(contWithSections.structuredContent).toHaveProperty('continuation', {
    tool: 'frparl_get_amendment',
    args: { ids: ['senat:amd:11'], sections: ['votes'] },
  });
  const contEmptySections = await runToolContract(getAmendmentTool, {
    ids: eleven,
    sections: [],
  });
  expect(contEmptySections.structuredContent).toHaveProperty('continuation', {
    tool: 'frparl_get_amendment',
    args: { ids: ['senat:amd:11'], sections: [] },
  });
  const contOmitted = await runToolContract(getAmendmentTool, { ids: eleven });
  expect(contOmitted.structuredContent).toHaveProperty('continuation', {
    tool: 'frparl_get_amendment',
    args: { ids: ['senat:amd:11'] },
  });

  // Unknown section name fails schema validation.
  const badSection: Record<string, unknown> = { sections: ['unknown'] };
  const invalid = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:7'],
    ...badSection,
  });
  expect(invalid.isError).toBe(true);
  expect(invalid.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
  });

  // Prove sections: [] skips reading dispositif, expose, detail, signers, relations, and votes.
  await editToolSnapshot((db) => {
    db.exec(`
      ALTER TABLE amendments RENAME TO amendments_raw;
      CREATE VIEW amendments AS SELECT rowid AS rowid,${Object.keys(amendmentColumns)
        .map((col) =>
          col === 'dispositif' || col === 'expose' || col === 'detail'
            ? `json('unselected column accessed') AS ${col}`
            : col,
        )
        .join(',')} FROM amendments_raw;
      DROP TABLE amendment_signers;
      DROP TABLE amendment_relations;
      DROP TABLE vote_amendments;
    `);
  });
  const skipped = await runToolContract(getAmendmentTool, {
    ids: ['senat:amd:7'],
    sections: [],
  });
  expect(skipped.isError).toBeFalsy();
  expect(skipped.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:7', number: 'I-7', raw_fate: 'Sort inédit' }],
  });
});
