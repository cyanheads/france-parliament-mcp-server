/** @fileoverview Sénat constituency selectors on a published generation without stored codes. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { searchMembersTool } from '../../src/mcp-server/tools/definitions/search-members.tool.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

type ExpectedPage = {
  items: unknown[];
  total: number;
  next_offset?: number | null;
  notices?: string[];
  effective_limit?: number;
};

async function search(
  input: Parameters<typeof runToolContract<typeof searchMembersTool>>[1],
  expected: ExpectedPage,
) {
  const result = await runToolContract(searchMembersTool, input);
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const block = result.content[0];
  const json = block?.type === 'text' ? /^```json\n([^\n]+)\n```/.exec(block.text)?.[1] : undefined;
  if (!json) throw new Error('Expected a fenced JSON object.');
  const { notices, effective_limit, ...body } = expected;
  expect(JSON.parse(json)).toMatchObject(body);
  const text = JSON.stringify(result.content);
  for (const notice of notices ?? []) expect(text).toContain(notice);
  if (effective_limit !== undefined)
    expect(text).toContain(`effective_limit:** ${effective_limit}`);
  return result;
}

describe('Sénat constituency selectors', () => {
  toolSnapshot();

  beforeEach(() =>
    editToolSnapshot((db) => {
      const insert = db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,department,constituency)
        VALUES ('fixture','v1','senat',?,?,?,?,?)`);
      for (const [id, name, status, label] of [
        ['12346A', 'Albert Exemple', 'current', 'Paris'],
        ['12347A', 'Béatrice Exemple', 'current', 'Paris'],
        ['12348A', 'Caroline Exemple', 'former', 'Paris'],
        ['12349A', 'Corse Exemple', 'current', 'Corse-du-Sud'],
        ['12350A', 'Guadeloupe Exemple', 'current', 'Guadeloupe'],
        ['12351A', 'Wallis Exemple', 'current', 'Iles Wallis et Futuna'],
        ['12352A', 'Étranger Exemple', 'current', 'Français établis hors de France'],
        ['12353A', 'Ancien Exemple', 'former', 'Corse'],
        ['12354A', 'Ain Exemple', 'current', 'Ain'],
      ] as const) {
        insert.run(id, name, status, label, label);
      }
    }),
  );

  it('keeps published labels, historical name lookup and Assemblée codes', async () => {
    await search(
      { department: 'corse', status: 'former' },
      {
        items: [
          expect.objectContaining({ id: '12353A', constituency: 'Corse', department_code: null }),
        ],
        total: 1,
      },
    );
    await search(
      { department: '69', chamber: 'assemblee' },
      {
        items: [expect.objectContaining({ id: 'PA10', department_code: '69' })],
        total: 1,
      },
    );
  });

  it('resolves code and name selectors against the existing Sénat snapshot', async () => {
    for (const [department, id, label, code] of [
      ['2a', '12349A', 'Corse-du-Sud', '2A'],
      ['971', '12350A', 'Guadeloupe', '971'],
      ['986', '12351A', 'Iles Wallis et Futuna', '986'],
      ['99', '12352A', 'Français établis hors de France', null],
      ['01', '12354A', 'Ain', '01'],
    ] as const) {
      const expected = {
        items: [expect.objectContaining({ id, constituency: label, department_code: code })],
        total: 1,
      };
      await search({ chamber: 'senat', department }, expected);
      await search({ chamber: 'senat', department: label, status: 'current' }, expected);
    }
  });

  it('combines a code with status and re-slices the filtered page', async () => {
    const input = { department: '75', status: 'current', limit: 1 } as const;
    await search(input, {
      items: [expect.objectContaining({ id: '12346A' })],
      total: 2,
      next_offset: 1,
    });
    await search(
      { ...input, offset: 1 },
      {
        items: [expect.objectContaining({ id: '12347A' })],
        total: 2,
        next_offset: null,
      },
    );
    await search(
      { ...input, offset: 2, limit: 101 },
      {
        items: [],
        total: 2,
        next_offset: null,
        effective_limit: 100,
        notices: [
          'Requested limit 101 was reduced to 100.',
          'The offset is past the last match. Start again at offset 0.',
        ],
      },
    );
  });

  it('gives recovery for an unknown or inexact Sénat code', async () => {
    for (const department of ['1', '00000', '2A!']) {
      await search(
        { chamber: 'senat', department },
        {
          items: [],
          total: 0,
          notices: ['Try a Sénat constituency name or code, or broaden the other filters.'],
        },
      );
    }
    await search(
      { department: '00000' },
      {
        items: [],
        total: 0,
        notices: ['Try a department or constituency name or code, or broaden the other filters.'],
      },
    );
  });

  it('keeps invalid-query recovery when a constituency code is supplied', async () => {
    const result = await runToolContract(searchMembersTool, {
      chamber: 'senat',
      department: '75',
      query: '!!!',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_selector' } },
    });
    expect(JSON.stringify(result.content)).toContain('Use at least one searchable word.');
  });
});
