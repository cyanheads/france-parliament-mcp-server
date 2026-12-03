/** @fileoverview Exact amendment discovery and reciprocal links on published snapshots. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { rebuildAmendmentGroupSpans } from '../../src/services/senat/amendment-groups.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot();

function updateFixture(sql: string) {
  return editToolSnapshot((db) => {
    db.exec(sql);
  });
}

beforeEach(async () => {
  await updateFixture(`
    INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date,end_date) VALUES
      ('fixture','v1','senat','12345A','group1','group','UC','Groupe Union Centriste et Indépendants','2024-10-01',NULL),
      ('fixture','v1','senat','12346A','group2','group','HIST','Groupe Union Centriste et Indépendants','2024-10-01','2024-12-31');
    INSERT INTO votes(source_id,revision,chamber,id,date,dossier_id,vote_link,detail) VALUES
      ('fixture','v1','senat','scr2024-8','2025-02-01','pjl24-100','date_seance',
        '{"amendable_text":"senat:2024:100","sitting_date":"2025-02-01"}');
    INSERT INTO vote_amendments(source_id,revision,chamber,vote_id,number) VALUES
      ('fixture','v1','senat','scr2024-8','II-12');
    INSERT INTO amendments(key,id,chamber,number,text_id,public_text_id,dossier_id,group_code,stage,filing_date,raw_fate,detail) VALUES
      ('base','senat:amd:12','senat','II-12','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-01',NULL,'{"num":"II-12","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
      ('rect','senat:amd:13','senat','II-12 rectifié','ameli:1','senat:2024:100','pjl24-100','UCI','séance','2025-01-31','Adopté','{"num":"II-12","rev":"1","group_name":"groupe Union Centriste et Indépendants"}'),
      ('late','senat:amd:14','senat','II-12 rectifié ter','ameli:1','senat:2024:100','pjl24-100',NULL,'séance','2025-02-02',NULL,'{"num":"II-12","rev":"3"}'),
      ('committee','senat:amd:15','senat','II-12','ameli:2','senat:2024:100','pjl24-100',NULL,'commission','2025-01-31',NULL,'{"num":"II-12","rev":"0"}'),
      ('historic','senat:amd:16','senat','II-120','ameli:3','senat:2024:100','pjl24-100','UCI','séance','2024-12-01',NULL,'{"num":"II-120","rev":"0","group_name":"groupe Union Centriste et Indépendants"}'),
      ('assembly','AMANR5L17PO838901B3211P0D1N000643','assemblee','643 (Rect)',NULL,'PRJLANR5L17B3211','DLR5L17N10','UC','séance','2025-01-31',NULL,NULL);
  `);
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
  for (const [offset, items, next_offset] of [
    [0, [{ id: 'senat:amd:14', number: 'II-12 rectifié ter' }], 1],
    [1, [{ id: 'senat:amd:13', number: 'II-12 rectifié' }], 2],
    [5, [], null],
  ] as const) {
    const result = await runToolContract(searchAmendmentsTool, {
      number: 'ii-12 rect.',
      text_id: 'senat:2024:100',
      stage: 'séance',
      limit: 1,
      offset,
    });
    expect.soft(result.structuredContent).toMatchObject({ items, total: 3, next_offset });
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
      { id: 'senat:amd:13', group_code: 'UCI' },
    ],
  });
  expect
    .soft(result.content[0])
    .toMatchObject({ text: expect.stringContaining('"group_code":"UCI"') });
  const last = await runToolContract(searchAmendmentsTool, { group: 'UC', offset: 2 });
  expect(last.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:12' }],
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
        { id: 'senat:amd:13', group_code: 'UCI' },
        { id: 'senat:amd:12', group_code: 'UCI' },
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
