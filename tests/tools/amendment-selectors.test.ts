/** @fileoverview Exact amendment discovery and reciprocal links on published snapshots. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import {
  amendmentNumberKey,
  baseAmendmentNumber,
  senatRevisionSuffixes,
} from '../../src/services/parliament/amendment-number.js';
import { rebuildSupersededAmendments } from '../../src/services/parliament/schema.js';
import { rebuildAmendmentGroupSpans } from '../../src/services/senat/amendment-groups.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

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
