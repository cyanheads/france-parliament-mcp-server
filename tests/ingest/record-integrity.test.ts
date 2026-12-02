/** @fileoverview Verify normalized auxiliary keys and Sénat resolution dates through SQLite. */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { getDossierTool } from '../../src/mcp-server/tools/definitions/get-dossier.tool.js';
import { searchDossiersTool } from '../../src/mcp-server/tools/definitions/search-dossiers.tool.js';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import { insertBatch } from '../../src/services/parliament/schema.js';
import { readSenat } from '../../src/services/senat/read-senat.js';
import { toolSnapshot } from '../helpers/tool-snapshot.js';
import { doslegArchive } from './senat-fixture.js';

toolSnapshot();

it('rejects duplicate position keys and rolls back the affected batch', async () => {
  const db = (await sqliteOpener())(
    join(process.env.FRPARL_DATA_DIR ?? '', 'generations/test.sqlite'),
    false,
  );
  try {
    const row = { chamber: 'senat', vote_id: 'scr2024-7', member_id: '12345A', position: 'contre' };
    expect(() =>
      insertBatch(db, {
        sourceId: 'sn-dosleg',
        revision: 'duplicate',
        table: 'vote_positions',
        rows: [{ ...row, member_id: '12347A' }, row],
      }),
    ).toThrow(/vote_positions/);
    expect(() =>
      insertBatch(db, {
        sourceId: 'sn-dosleg',
        revision: 'missing-key',
        table: 'vote_positions',
        rows: [{ chamber: 'senat', vote_id: 'scr2024-7', position: 'pour' }],
      }),
    ).toThrow(/vote_positions.member_id/);
    expect(
      db.prepare("SELECT count(*) AS total FROM vote_positions WHERE vote_id='scr2024-7'").get(),
    ).toEqual({ total: 2 });
  } finally {
    db.close();
  }
});

it('publishes calendar dates for resolution adoption and journal publication separately', async () => {
  const dir = process.env.FRPARL_DATA_DIR ?? '';
  const path = join(dir, 'dosleg.zip');
  await writeFile(path, doslegArchive(true));
  const db = (await sqliteOpener())(join(dir, 'generations/test.sqlite'), false);
  try {
    for await (const batch of readSenat({
      path,
      db,
      sourceId: 'sn-dosleg',
      revision: 'test',
      signal: new AbortController().signal,
      skip() {},
    }))
      insertBatch(db, batch);
  } finally {
    db.close();
  }

  const detail = await runToolContract(getDossierTool, { id: 'ppre26-018' });
  expect(detail.structuredContent).toMatchObject({
    found: true,
    dossier: {
      dossiers: [
        expect.objectContaining({
          state: 'adopted',
          promulgation_date: null,
          jo_date: '2026-10-09',
        }),
      ],
      timeline: [expect.objectContaining({ code: 'adoption', date: '2026-10-08' })],
    },
  });
  const detailText = detail.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  expect(detailText).toMatch(/"jo_date":\s*"2026-10-09"/);
  expect(detailText).toMatch(/"date":\s*"2026-10-08"/);
  expect(detailText).toMatch(/"promulgation_date":\s*null/);
  const selector = { procedure: 'proposition_de_resolution' };
  const adopted = await runToolContract(searchDossiersTool, {
    ...selector,
    state: 'adopted',
    limit: 101,
  });
  expect(adopted.structuredContent).toMatchObject({
    items: [
      expect.objectContaining({
        id: 'ppre26-018',
        last_date: '2026-10-08',
        promulgation_date: null,
      }),
    ],
    total: 1,
    effective_limit: 100,
  });
  expect(JSON.stringify(adopted.content)).toContain('2026-10-08');
  for (const input of [
    { ...selector, state: 'promulgated' as const },
    { ...selector, offset: 1 },
  ]) {
    const empty = await runToolContract(searchDossiersTool, input);
    expect(empty.structuredContent).toMatchObject({ items: [], next_offset: null });
  }
  const invalid = await runToolContract(searchDossiersTool, {
    ...selector,
    from_date: '2026-10-09',
    to_date: '2026-10-08',
  });
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_selector' } },
  });
  expect(JSON.stringify(invalid.content)).toContain('from_date must be on or before');
});
