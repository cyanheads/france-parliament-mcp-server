/** @fileoverview Named dissent filtering and vote group summaries over a published snapshot. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

function read(result: Awaited<ReturnType<typeof runToolContract>>) {
  expect(result.isError).toBeFalsy();
  const body = result.content[0];
  if (body?.type !== 'text') throw new Error('Expected a text block.');
  const match = /^```json\n([^\n]+)\n```/.exec(body.text);
  if (!match?.[1]) throw new Error('Expected a fenced JSON object.');
  const payload = JSON.parse(match[1]);
  const structured = result.structuredContent;
  if (!structured || typeof structured !== 'object')
    throw new Error('Expected a structured result.');
  expect(structured).toMatchObject(payload);
  if ('items' in structured) expect(payload.items).toEqual(structured.items);
  if ('vote' in structured) expect(payload.vote).toEqual(structured.vote);
  return { ...payload, ...structured };
}

describe('vote result options', () => {
  toolSnapshot();

  it('keeps ordinary position pages, group totals, and compact vote search separate', async () => {
    const detail = read(
      await runToolContract(getVoteTool, { id: 'scr2024-7', positions_limit: 1 }),
    );
    expect(detail.vote).toMatchObject({
      groups: [{ group_key: 'ECO', majority: 'contre', provenance: 'derived' }],
      positions: [{ member_id: '12345A', position: 'pour' }],
      positions_total: 2,
      next_offset: 1,
    });
    const search = read(await runToolContract(searchVotesTool, { chamber: 'senat' }));
    expect(search.items).toMatchObject([{ id: 'scr2024-7', tallies: { pour: 1, contre: 2 } }]);
    expect(search.items[0]).not.toHaveProperty('groups');
  });

  it('counts and pages named departures after applying the group and position selectors', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,date)
          VALUES ('fixture','v1','assemblee','VTANR5L17V8280','2026-07-15');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,majority,provenance,pour,contre,abstention)
          VALUES ('fixture','v1','assemblee','VTANR5L17V8280','PO845407:1','EPR','abstention','published',64,18,9);
      `);
      const position = db.prepare(`INSERT INTO vote_positions
        (source_id,revision,chamber,vote_id,member_id,position,group_key,group_code)
        VALUES ('fixture','v1','assemblee','VTANR5L17V8280',?,?,'PO845407:1','EPR')`);
      // Named records and counts from https://www.assemblee-nationale.fr/dyn/17/scrutins/8280.
      for (const id of [
        'PA267200',
        'PA345722',
        'PA719550',
        'PA719798',
        'PA719890',
        'PA721024',
        'PA721764',
        'PA722102',
        'PA757225',
        'PA794802',
        'PA795050',
        'PA795528',
        'PA795722',
        'PA795908',
        'PA795954',
        'PA795962',
        'PA817203',
        'PA841927',
      ])
        position.run(id, 'contre');
      position.run('PA717379', 'abstention');
      position.run('PA606507', 'pour');
    });
    const input = { id: 'VTANR5L17V8280', against_group: true, group: 'EPR' };
    const dissent = read(await runToolContract(getVoteTool, { ...input, positions_limit: 601 }));
    expect(dissent.vote.positions_total).toBe(19);
    expect(dissent.vote.groups).toMatchObject([
      { majority: 'abstention', counted_majority: 'pour' },
    ]);
    expect(dissent.effective_limit).toBe(600);
    const position: 'contre' = 'contre';
    const page = { ...input, position, positions_limit: 1 };
    const first = read(await runToolContract(getVoteTool, page));
    expect(first.vote).toMatchObject({
      positions: [{ member_id: 'PA267200', position: 'contre' }],
      positions_total: 18,
      next_offset: 1,
    });
    const second = read(await runToolContract(getVoteTool, { ...page, offset: first.next_offset }));
    expect(second.vote).toMatchObject({
      positions: [{ member_id: 'PA345722', position: 'contre' }],
      positions_total: 18,
      next_offset: 2,
    });
    const pastEnd = read(await runToolContract(getVoteTool, { ...page, offset: 18 }));
    expect(pastEnd.vote).toMatchObject({ positions: [], positions_total: 18, next_offset: null });
    expect(pastEnd.notices).toContain(
      'The offset is past the last named position. Start again at offset 0.',
    );
    const empty = await runToolContract(getVoteTool, { ...input, position: 'pour' });
    expect(read(empty).vote).toMatchObject({
      positions: [],
      positions_total: 0,
      next_offset: null,
    });
    const recovery = 'To search all named positions, omit against_group, group and position.';
    expect(JSON.stringify(empty.content)).toContain(recovery);
    const unknown = await runToolContract(getVoteTool, { ...input, group: 'UNKNOWN' });
    expect(read(unknown).vote.positions_total).toBe(0);
    expect(read(unknown).notices).toContain(`No named positions match these filters. ${recovery}`);
    expect(JSON.stringify(unknown.content)).toContain(recovery);
    const ordinary = read(await runToolContract(getVoteTool, { ...input, against_group: false }));
    expect(ordinary.vote.positions_total).toBe(20);
  });

  it('attaches compact groups to mixed chamber pages without changing search rows', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,majority,provenance,pour,contre,abstention,detail)
          VALUES ('fixture','v1','assemblee','VTANR5L17V25','PO0:0',NULL,'pour','published',0,1,0,'{"source":true}'),
          ('fixture','v1','assemblee','VTANR5L17V25','PO0:1',NULL,'pour','published',1,1,0,NULL),
          ('fixture','v1','senat','scr2024-7','unresolved',NULL,NULL,'derived',0,1,0,NULL);
      `);
    });
    const input = { limit: 3, include_groups: true };
    const page = read(await runToolContract(searchVotesTool, input));
    expect(page.total).toBe(26);
    expect(page.next_offset).toBe(3);
    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      'scr2024-7',
      'VTANR5L17V25',
      'VTANR5L17V24',
    ]);
    expect(page.items[0].groups).toEqual([
      {
        group_key: 'ECO',
        group_code: 'ECO',
        label: 'Groupe Écologie',
        majority: 'contre',
        provenance: 'derived',
        pour: null,
        contre: null,
        abstention: null,
        non_votant: null,
      },
      {
        group_key: 'unresolved',
        group_code: null,
        label: null,
        majority: null,
        provenance: 'derived',
        pour: 0,
        contre: 1,
        abstention: 0,
        non_votant: null,
      },
    ]);
    expect(page.items[1].groups).toEqual([
      {
        group_key: 'PO0:0',
        group_code: null,
        label: null,
        majority: 'pour',
        counted_majority: 'contre',
        provenance: 'published',
        pour: 0,
        contre: 1,
        abstention: 0,
        non_votant: null,
      },
      {
        group_key: 'PO0:1',
        group_code: null,
        label: null,
        majority: 'pour',
        counted_majority: null,
        provenance: 'published',
        pour: 1,
        contre: 1,
        abstention: 0,
        non_votant: null,
      },
    ]);
    expect(page.items[2].groups).toEqual([]);
    const member = read(await runToolContract(searchVotesTool, { ...input, member_id: 'PA10' }));
    expect(member.items[0]).toMatchObject({
      id: 'scr2024-7',
      member_id: '12345A',
      position: 'pour',
      groups: page.items[0].groups,
    });
    const next = read(
      await runToolContract(searchVotesTool, { ...input, offset: page.next_offset }),
    );
    expect(next.items[0]).toMatchObject({ id: 'VTANR5L17V23', groups: [] });
    const pastEnd = read(
      await runToolContract(searchVotesTool, { ...input, limit: 101, offset: 26 }),
    );
    expect(pastEnd).toMatchObject({
      items: [],
      total: 26,
      next_offset: null,
      effective_limit: 100,
    });
    const ordinary = read(
      await runToolContract(searchVotesTool, { ...input, include_groups: false }),
    );
    expect(ordinary.items[0]).not.toHaveProperty('groups');
  });

  it('preserves selector errors and recovery guidance', async () => {
    const detail = await runToolContract(getVoteTool, {
      id: 'scr2024-7',
      session: '2024',
      against_group: true,
    });
    const search = await runToolContract(searchVotesTool, {
      against_group: true,
      include_groups: true,
    });
    for (const result of [detail, search]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_selector' } },
      });
      expect(JSON.stringify(result.content)).toContain('invalid_selector');
    }
    expect(JSON.stringify(detail.content)).toContain('supply both Sénat session and number');
    expect(JSON.stringify(search.content)).toContain('Supply member_id for position filters');

    const invalidDissent: Record<string, unknown> = { against_group: 'maybe' };
    const invalidGroups: Record<string, unknown> = { include_groups: 'maybe' };
    for (const result of [
      await runToolContract(getVoteTool, { id: 'scr2024-7', ...invalidDissent }),
      await runToolContract(searchVotesTool, { ...invalidGroups }),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_arguments' } },
      });
      expect(JSON.stringify(result.content)).toContain('invalid_arguments');
    }
  });
});

describe('vote options on a cold mirror', () => {
  toolSnapshot(false);

  it('surfaces the mirror recovery instructions with either option', async () => {
    for (const result of [
      await runToolContract(getVoteTool, { id: 'scr2024-7', against_group: true }),
      await runToolContract(searchVotesTool, { include_groups: true }),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'mirror_not_ready' },
        },
      });
      expect(JSON.stringify(result.content)).toContain('mirror:init');
    }
  });
});
