/** @fileoverview Amendment group attribution and facet contracts against published snapshots. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import type { AmendmentFacet } from '../../src/services/parliament/amendment-facets.js';
import { Filters } from '../../src/services/parliament/queries.js';
import { rebuildSupersededAmendments } from '../../src/services/parliament/schema.js';
import {
  filterAmendmentGroups,
  rebuildAmendmentGroupRoutes,
  rebuildAmendmentGroupSpans,
} from '../../src/services/senat/amendment-groups.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot();

function populateHistoricalGroups() {
  return editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date,end_date) VALUES
        ('fixture','v1','senat','12345A','crc','group','CRC','Groupe CRCE - Kanaky','2017-10-03',NULL),
        ('fixture','v1','senat','12345A','soc','group','SOC','Groupe Socialiste, Écologiste et Républicain','2011-10-01',NULL),
        ('fixture','v1','senat','12345A','ump','group','UMP','Groupe Les Républicains','2012-10-01',NULL),
        ('fixture','v1','senat','12345A','uc','group','UC','Groupe Union Centriste et Indépendants','2024-10-01',NULL),
        ('fixture','v1','senat','12345A','lrem','group','LREM','Groupe Rassemblement des démocrates, progressistes et indépendants','2026-10-05',NULL),
        ('fixture','v1','senat','12345A','other','group','OTHER','Groupe Union Centriste et Indépendants','2026-11-01','2026-11-30');
      INSERT INTO amendments(key,id,chamber,dossier_id,group_code,filing_date,detail) VALUES
        ('crce-2023','senat:amd:1180326','senat',NULL,'CRCE20231003','2020-12-07','{"group_name":"groupe CRCE","depositor_kind":"G"}'),
        ('crce','senat:amd:10','senat',NULL,'CRCE','2026-12-01','{"group_name":"Groupe CRCE - Kanaky"}'),
        ('soc-2015','senat:amd:1047525','senat',NULL,'SOC20150610','2014-07-10','{"group_name":"Groupe socialiste et apparentés"}'),
        ('soc','senat:amd:11','senat',NULL,'SOC','2014-07-09','{"group_name":"Groupe socialiste et apparentés"}'),
        ('ump','senat:amd:12','senat',NULL,'UMP','2014-12-18','{"group_name":"Groupe Les Républicains"}'),
        ('republicains','senat:amd:1054265','senat',NULL,'REPUBLICAINS','2014-12-19','{"group_name":"groupe Les Républicains"}'),
        ('uc','senat:amd:1321435','senat','ppl24-661','UC','2026-05-11','{"group_name":"groupe Union Centriste"}'),
        ('uci','senat:amd:13','senat',NULL,'UCI','2026-12-01','{"group_name":"Groupe Union Centriste et Indépendants"}'),
        ('larem','senat:amd:14','senat',NULL,'LaREM','2026-12-01','{"group_name":"Groupe Rassemblement des démocrates, progressistes et indépendants"}'),
        ('ambiguous','senat:amd:15','senat',NULL,'UCI','2026-11-15','{"group_name":"Groupe Union Centriste et Indépendants"}'),
        ('unverified','senat:amd:16','senat',NULL,'UCI','2026-12-01','{"group_name":"Another parliamentary group"}'),
        ('assemblee','AMANR5L17PO838901B3211P0D1N000643','assemblee',NULL,'UC','2026-12-01',NULL);
    `);
    rebuildAmendmentGroupSpans(db);
  });
}

it('preserves the four verified #23 aliases, literal recovery, and Assemblée matches', async () => {
  await populateHistoricalGroups();
  for (const [group, id, group_code] of [
    ['CRC', 'senat:amd:10', 'CRCE'],
    ['UC', 'senat:amd:13', 'UCI'],
    ['LREM', 'senat:amd:14', 'LaREM'],
  ] as const) {
    const result = await runToolContract(searchAmendmentsTool, {
      group,
      chamber: 'senat',
      from_date: '2026-12-01',
    });
    expect(result.structuredContent).toMatchObject({ items: [{ id, group_code }], total: 1 });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining(id) });
  }
  const ump = await runToolContract(searchAmendmentsTool, { group: 'UMP' });
  expect(ump.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:1054265' }, { id: 'senat:amd:12' }],
    total: 2,
  });
  const ambiguous = await runToolContract(searchAmendmentsTool, {
    group: 'uci',
    from_date: '2026-11-01',
  });
  expect(ambiguous.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:13' }, { id: 'senat:amd:16' }, { id: 'senat:amd:15' }],
    total: 3,
  });
  const assemblee = await runToolContract(searchAmendmentsTool, {
    group: 'UC',
    chamber: 'assemblee',
  });
  expect(assemblee.structuredContent).toMatchObject({
    items: [{ id: 'AMANR5L17PO838901B3211P0D1N000643' }],
    total: 1,
  });
});

it('finds verified historical filings from either code before pagination', async () => {
  await populateHistoricalGroups();
  for (const { groups, selectors, ids } of [
    {
      groups: ['CRC', 'CRCE20231003'],
      selectors: { from_date: '2019-01-01', to_date: '2020-12-31' },
      ids: ['senat:amd:1180326'],
    },
    {
      groups: ['SOC', 'SOC20150610'],
      selectors: { from_date: '2012-01-01', to_date: '2014-12-31' },
      ids: ['senat:amd:1047525', 'senat:amd:11'],
    },
    {
      groups: ['UMP', 'REPUBLICAINS'],
      selectors: { from_date: '2013-01-01', to_date: '2014-12-31' },
      ids: ['senat:amd:1054265', 'senat:amd:12'],
    },
    {
      groups: ['UC', 'UCI'],
      selectors: { dossier_id: 'ppl24-661' },
      ids: ['senat:amd:1321435'],
    },
  ] as const) {
    for (const group of groups) {
      const query = { chamber: 'senat' as const, group, ...selectors, limit: 1 };
      const first = await runToolContract(searchAmendmentsTool, query);
      expect.soft(first.structuredContent, group).toMatchObject({
        items: [{ id: ids[0] }],
        total: ids.length,
        next_offset: ids.length > 1 ? 1 : null,
      });
      expect.soft(first.content[0], group).toMatchObject({ text: expect.stringContaining(ids[0]) });
      if (ids.length > 1) {
        const second = await runToolContract(searchAmendmentsTool, { ...query, offset: 1 });
        expect.soft(second.structuredContent, group).toMatchObject({
          items: [{ id: ids[1] }],
          total: ids.length,
          next_offset: null,
        });
      }
    }
  }
});

it('partitions the complete filtered dossier in both outputs, independently of pagination', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date) VALUES
        ('fixture','v1','senat','12345A','uc','group','UC','Groupe Union Centriste et Indépendants','2024-10-01');
      INSERT INTO amendments(key,id,chamber,number,text_id,dossier_id,stage,group_code,article,filing_date,fate,raw_fate,detail) VALUES
        ('sn-old','senat:amd:8','senat','9','ameli:7','pjl24-100','séance','UCI','Article 8','2025-01-31','rejected',NULL,'{"rev":0,"group_name":"Groupe Union Centriste et Indépendants"}'),
        ('sn-new','senat:amd:9','senat','9 rectifié','ameli:7','pjl24-100','séance','UCI','Article 8','2025-02-01',NULL,'Tombé','{"rev":1,"group_name":"Groupe Union Centriste et Indépendants"}'),
        ('an','AMANR5L17PO838901B3211P0D1N000643','assemblee','643',NULL,'DLR5L17N10','commission','UC','Article 8','2025-01-30','adopted',NULL,NULL);
    `);
    rebuildSupersededAmendments(db);
  });
  const facets: AmendmentFacet[] = ['chamber', 'article', 'group_code', 'fate', 'stage', 'fate'];
  const selectors = { dossier_id: 'DLR5L17N10', facets, limit: 1 };
  const expected = {
    chamber: [
      { value: 'senat', count: 2 },
      { value: 'assemblee', count: 1 },
    ],
    article: [
      { value: 'Article 8', count: 2 },
      { value: 'Après article 4', count: 1 },
    ],
    group_code: [
      { value: 'UC', count: 2 },
      { value: null, count: 1 },
    ],
    fate: [
      { value: null, count: 1 },
      { value: 'adopted', count: 1 },
      { value: 'fell', count: 1 },
    ],
    stage: [
      { value: 'séance', count: 2 },
      { value: 'commission', count: 1 },
    ],
  };
  for (const offset of [0, 50]) {
    const result = await runToolContract(searchAmendmentsTool, { ...selectors, offset });
    expect.soft(result.structuredContent).toMatchObject({
      items: offset === 0 ? [{ id: 'senat:amd:9', group_code: 'UCI' }] : [],
      total: 3,
      next_offset: offset === 0 ? 1 : null,
      facets: expected,
    });
    const first = result.content[0];
    if (first?.type !== 'text') throw new Error('Expected formatted JSON.');
    const formatted = first.text.split('\n')[1];
    expect.soft(formatted && JSON.parse(formatted)).toMatchObject({ facets: expected });
  }
  const roundTrip = await runToolContract(searchAmendmentsTool, { ...selectors, group: 'UC' });
  expect.soft(roundTrip.structuredContent).toMatchObject({ total: 2 });
});

it('discovers an observed unique code on staged mirrors and discloses older source coverage', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date) VALUES
        ('fixture','v1','senat','12345A','cx','group','CX','Groupe exemple','2020-01-01');
      INSERT INTO amendments(key,id,chamber,group_code,filing_date,detail) VALUES
        ('senat-cx','senat:amd:100','senat','CX','2025-01-01','{"group_name":"Groupe exemple"}'),
        ('senat-cxd','senat:amd:101','senat','CXD','2025-01-01','{"group_name":"Groupe exemple"}'),
        ('senat-cx-later','senat:amd:102','senat','CX','2025-01-02','{"group_name":"Groupe exemple"}');
    `);
  });
  const legacy = await runToolContract(searchAmendmentsTool, {
    group: 'CXD',
    from_date: '2025-01-02',
    facets: ['group_code'],
  });
  expect(legacy.structuredContent).toMatchObject({
    total: 0,
    facets: { group_code: [] },
    notices: [expect.stringContaining('legacy mirror')],
  });
  expect(legacy.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('mirror:top-up') }),
    ]),
  );
  await editToolSnapshot((db) => {
    rebuildAmendmentGroupRoutes(db);
    const f = new Filters();
    const groups = filterAmendmentGroups(db, f, 'CX', 'senat', {
      fromDate: '2025-01-01',
      toDate: '2025-01-02',
    });
    if (!groups) throw new Error('Expected discoverable group alias.');
    const plan = db
      .prepare<{ detail: string }>(
        `EXPLAIN QUERY PLAN WITH ${groups.sql} selected AS (SELECT a.rowid FROM amendments a${f.sql})
           SELECT * FROM selected`,
      )
      .all(...groups.args, ...f.args);
    expect(plan.map(({ detail }) => detail)).toEqual(
      expect.arrayContaining([expect.stringMatching(/SEARCH .*amendments_by_group_label_date/)]),
    );
  });
  const roster = await runToolContract(searchAmendmentsTool, {
    group: 'CX',
    facets: ['group_code'],
  });
  expect(roster.structuredContent).toMatchObject({
    items: [
      { id: 'senat:amd:102' },
      { id: 'senat:amd:100' },
      { id: 'senat:amd:101', group_code: 'CXD' },
    ],
    total: 3,
    facets: { group_code: [{ value: 'CX', count: 3 }] },
  });
  const dated = await runToolContract(searchAmendmentsTool, {
    group: 'CXD',
    facets: ['group_code'],
  });
  expect(dated.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:100' }, { id: 'senat:amd:101' }],
    total: 2,
    facets: { group_code: [{ value: 'CX', count: 2 }] },
  });
});

it('applies the same null bucket beyond both page caps and rejects invalid facet selectors', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<101)
      INSERT INTO amendments(key,id,chamber,dossier_id,filing_date,dispositif)
      SELECT 'facet-'||i,'senat:amd:'||(1000+i),'senat','ppl24-661','2026-05-01','Texte' FROM n;
    `);
  });
  for (const [include_text, expectedLength] of [
    [false, 100],
    [true, 25],
  ] as const) {
    const page = await runToolContract(searchAmendmentsTool, {
      dossier_id: 'ppl24-661',
      facets: ['fate'],
      include_text,
      limit: 200,
    });
    expect(page.structuredContent).toMatchObject({
      total: 101,
      next_offset: expectedLength,
      effective_limit: expectedLength,
      facets: { fate: [{ value: null, count: 101 }] },
    });
    expect(page.structuredContent).toHaveProperty('items.length', expectedLength);
    expect(page.content[0]).toMatchObject({
      text: expect.stringContaining('"fate":[{"value":null,"count":101}]'),
    });
  }
  const omitted = await runToolContract(searchAmendmentsTool, { limit: 1 });
  expect(omitted.structuredContent).not.toHaveProperty('facets');
  expect(omitted.content[0]).toMatchObject({ text: expect.not.stringContaining('"facets"') });
  const invalidInput: Record<string, unknown> = { facets: ['group'] };
  const invalid = await runToolContract(searchAmendmentsTool, invalidInput);
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
  expect(invalid.content[0]).toMatchObject({ text: expect.stringContaining('facets') });
  const conflict = await runToolContract(searchAmendmentsTool, {
    session: '2024',
    facets: ['chamber'],
  });
  expect(conflict.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_selector' } },
  });
  expect(conflict.content[0]).toMatchObject({ text: expect.stringContaining('text_number') });
});
