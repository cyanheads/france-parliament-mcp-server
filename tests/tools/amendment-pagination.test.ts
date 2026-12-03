/** @fileoverview Deep amendment pages read full text only after selecting the requested rows. */
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { amendmentColumns } from '../../src/services/parliament/schema.js';
import { toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot();

it('reads the text of the last amendment without evaluating the skipped payloads', async () => {
  const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
  try {
    db.exec(`ALTER TABLE amendments RENAME TO archived;
      INSERT INTO archived(key,id,chamber,filing_date,dispositif) VALUES('last','senat:amd:1','senat','1900-01-01','Texte final');
      CREATE VIEW amendments AS SELECT rowid AS rowid,${Object.keys(amendmentColumns)
        .map((name) =>
          name === 'dispositif' || name === 'raw_fate'
            ? `CASE WHEN id='senat:amd:1' THEN ${name} ELSE json('off-page payload accessed') END AS ${name}`
            : name,
        )
        .join(',')} FROM archived`);
    const total = db.prepare<{ n: number }>('SELECT count(*) AS n FROM amendments').get()?.n;
    if (!total) throw new Error('Expected a populated fixture.');
    const result = await runToolContract(searchAmendmentsTool, {
      offset: total - 1,
      limit: 2,
      include_text: true,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 'senat:amd:1', dispositif: 'Texte final' }],
      next_offset: null,
    });
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Texte final'),
    });
  } finally {
    db.close();
  }
});

it('keeps unrecognized fates unclassified in search and detail', async () => {
  const search = await runToolContract(searchAmendmentsTool, {});
  const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:7'] });
  for (const result of [search, detail]) {
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 'senat:amd:7', fate: null, raw_fate: 'Sort inédit' }],
    });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"fate":null') });
  }
});

it('filters normalized and legacy fallen rows before counting and selecting pages', async () => {
  const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
  try {
    db.exec(`INSERT INTO amendments(key,id,chamber,filing_date,fate,raw_fate) VALUES
      ('fell1','senat:amd:101','senat','2025-02-04','fell','Tombé'),
      ('pending','senat:amd:102','senat','2025-02-03',NULL,NULL),
      ('other','senat:amd:103','senat','2025-02-02',NULL,'Satisfait ou sans objet'),
      ('inadmissible','senat:amd:104','senat','2025-02-01','inadmissible','Tombé'),
      ('fell2','senat:amd:105','senat','2025-01-01',NULL,'Tombé');
      INSERT INTO reference_values(source_id,revision,chamber,topic,code,label,detail) VALUES
      ('an-amendements','v1','assemblee','amendment_fates','Tombé','Tombé','{"fate":null}');`);
  } finally {
    db.close();
  }
  for (const [offset, id, next_offset] of [
    [0, 'senat:amd:101', 1],
    [1, 'senat:amd:105', null],
    [9, null, null],
  ] as const) {
    const result = await runToolContract(searchAmendmentsTool, {
      fate: 'fell',
      limit: 1,
      offset,
    });
    expect.soft(result.isError).toBeFalsy();
    expect.soft(result.structuredContent).toMatchObject({
      items: id === null ? [] : [{ id, fate: 'fell', raw_fate: 'Tombé' }],
      total: 2,
      next_offset,
    });
    if (id !== null)
      expect
        .soft(result.content[0])
        .toMatchObject({ text: expect.stringContaining('"fate":"fell"') });
  }
  const empty = await runToolContract(searchAmendmentsTool, { fate: 'fell', chamber: 'assemblee' });
  expect.soft(empty.structuredContent).toMatchObject({ items: [], total: 0, next_offset: null });
  const inadmissible = await runToolContract(searchAmendmentsTool, { fate: 'inadmissible' });
  expect(inadmissible.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:104', fate: 'inadmissible', raw_fate: 'Tombé' }],
    total: 1,
  });
  const detail = await runToolContract(getAmendmentTool, { ids: ['senat:amd:105'] });
  expect.soft(detail.structuredContent).toMatchObject({
    items: [{ id: 'senat:amd:105', fate: 'fell', raw_fate: 'Tombé' }],
  });
  expect.soft(detail.content[0]).toMatchObject({ text: expect.stringContaining('"fate":"fell"') });
  const reference = await runToolContract(listReferenceTool, { topic: 'amendment_fates' });
  expect(reference.structuredContent).toMatchObject({
    items: [{ chamber: 'assemblee', code: 'Tombé', label: 'Tombé', fate: 'fell' }],
  });
  expect(reference.content[0]).toMatchObject({ text: expect.stringContaining('"fate":"fell"') });
});

it('preserves the amendment text cap and rejects published labels as filter values', async () => {
  const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
  try {
    db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<26)
      INSERT INTO amendments(key,id,chamber,fate,raw_fate,dispositif)
      SELECT 'fell'||i,'senat:amd:'||(100+i),'senat',NULL,'Tombé','Texte tombé' FROM n;`);
  } finally {
    db.close();
  }
  const first = await runToolContract(searchAmendmentsTool, {
    fate: 'fell',
    limit: 100,
    include_text: true,
  });
  expect(first.structuredContent).toMatchObject({ total: 26, next_offset: 25 });
  expect(first.structuredContent).toHaveProperty('items.length', 25);
  expect(first.content[0]).toMatchObject({ text: expect.stringContaining('Texte tombé') });
  const last = await runToolContract(searchAmendmentsTool, {
    fate: 'fell',
    offset: 25,
    include_text: true,
  });
  expect(last.structuredContent).toMatchObject({
    total: 26,
    next_offset: null,
    items: [{ id: 'senat:amd:126', fate: 'fell', dispositif: 'Texte tombé' }],
  });
  const invalidInput: Record<string, unknown> = { fate: 'Tombé' };
  const invalid = await runToolContract(searchAmendmentsTool, invalidInput);
  expect(invalid.isError).toBe(true);
  expect(invalid.structuredContent).toMatchObject({
    error: { code: -32602, data: { reason: 'invalid_arguments' } },
  });
});
