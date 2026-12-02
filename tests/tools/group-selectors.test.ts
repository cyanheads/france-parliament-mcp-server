/** @fileoverview Political group selectors and references over a published mirror. */
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { toolSnapshot, voteUrl } from '../helpers/tool-snapshot.js';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

function expectResult(result: ToolResult, expected: object) {
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const body = result.content[0];
  if (body?.type !== 'text') throw new Error('Expected a text block.');
  const match = /^```json\n([^\n]+)\n```/.exec(body.text);
  if (!match?.[1]) throw new Error('Expected a fenced JSON object.');
  expect(JSON.parse(match[1])).toMatchObject(expected);
}

function text(result: ToolResult) {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

describe('published groups', () => {
  toolSnapshot();

  beforeEach(async () => {
    const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
    try {
      db.exec(`INSERT INTO organs(source_id,revision,chamber,id,kind,label,end_date,detail) VALUES
        ('fixture','v1','assemblee','PO20','GP','Groupe Écologie',NULL,'{"libelleAbrev":"ECO","libelleAbrege":"Eco"}'),
        ('fixture','v1','assemblee','PO21','GP','Autre groupe',NULL,'{"libelleAbrege":{"#text":"AG"}}'),
        ('fixture','v1','assemblee','PO22','GP','Ancien groupe','2000-01-01','{"libelleAbrev":"OLD"}');
        INSERT INTO members(source_id,revision,chamber,id,name,status,group_code,group_name)
        VALUES ('fixture','v1','senat','12347A','Test Sénat','current','ECO','Groupe Écologie');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,provenance,pour,contre) VALUES
        ('fixture','v1','senat','scr2024-7','unresolved','derived',1,1),
        ('fixture','v1','assemblee','VTANR5L17V25','PO0:0','published',1,0),
        ('fixture','v1','assemblee','VTANR5L17V25','PO0:1','published',0,1);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,detail) VALUES
        ('fixture','v1','senat','scr2024-7','12347A','pour',NULL),
        ('fixture','v1','senat','scr2024-7','12348A','contre',NULL),
        ('fixture','v1','assemblee','VTANR5L17V25','PA11','pour','{"source_group_key":"PO0:0"}');`);
    } finally {
      db.close();
    }
  });

  it('retrieves unresolved Sénat positions on successive pages with unknown affiliation', async () => {
    const filter = { id: voteUrl, group: 'Unresolved' };
    const groups = expect.arrayContaining([
      expect.objectContaining({ group_key: 'unresolved', group_code: null, pour: 1, contre: 1 }),
    ]);
    expectResult(await runToolContract(getVoteTool, { ...filter, positions_limit: 1 }), {
      vote: {
        groups,
        positions: [expect.objectContaining({ member_id: '12347A', group_code: null })],
        positions_total: 2,
        next_offset: 1,
      },
    });
    const second = await runToolContract(getVoteTool, {
      ...filter,
      offset: 1,
      positions_limit: 601,
    });
    expectResult(second, {
      vote: {
        groups,
        positions: [expect.objectContaining({ member_id: '12348A', group_code: null })],
        positions_total: 2,
        next_offset: null,
      },
    });
    expect(second.structuredContent).toHaveProperty('effective_limit', 600);
    expect(text(second)).toContain('the maximum is 600');

    const past = await runToolContract(getVoteTool, { ...filter, offset: 2 });
    expectResult(past, { vote: { positions: [], positions_total: 2, next_offset: null } });
    expect(text(past)).toContain('The offset is past the last named position.');

    const empty = await runToolContract(getVoteTool, { ...filter, position: 'abstention' });
    expectResult(empty, { vote: { positions: [], positions_total: 0, next_offset: null } });
    expect(text(empty)).toContain('No named positions match these filters.');
  });

  it('keeps anonymous Assemblée vote blocks distinct from the Sénat unresolved bucket', async () => {
    expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V25', group: 'unresolved' }), {
      vote: {
        groups: [
          expect.objectContaining({ group_key: 'PO0:0', pour: 1, contre: 0 }),
          expect.objectContaining({ group_key: 'PO0:1', pour: 0, contre: 1 }),
        ],
        positions: [],
        positions_total: 0,
      },
    });
  });

  it('lists one row per current Assemblée organ with its published code and ID', async () => {
    expectResult(await runToolContract(listReferenceTool, { topic: 'groups' }), {
      topic: 'groups',
      items: [
        { chamber: 'assemblee', code: 'AG', organ_id: 'PO21', label: 'Autre groupe' },
        { chamber: 'assemblee', code: 'ECO', organ_id: 'PO20', label: 'Groupe Écologie' },
        { chamber: 'senat', code: 'ECO', label: 'Groupe Écologie' },
      ],
    });
  });

  it('rejects conflicting vote selectors before resolving the group', async () => {
    const result = await runToolContract(getVoteTool, {
      id: voteUrl,
      session: '2024',
      number: 7,
      group: 'unresolved',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_selector' } },
    });
    expect(text(result)).toContain('Provide either a vote ID');
  });
});

describe('cold group data', () => {
  toolSnapshot(false);

  it('reports initialization guidance for groups and votes', async () => {
    const groups = await runToolContract(listReferenceTool, { topic: 'groups' });
    expectResult(groups, { topic: 'groups', items: [] });
    expect(groups.structuredContent).toHaveProperty(
      'notice',
      expect.stringContaining('mirror:init'),
    );
    expect(text(groups)).toContain('mirror:init');

    const vote = await runToolContract(getVoteTool, { id: voteUrl, group: 'unresolved' });
    expect(vote.isError).toBe(true);
    expect(vote.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { reason: 'mirror_not_ready' } },
    });
    expect(text(vote)).toContain('mirror:init');
  });
});
