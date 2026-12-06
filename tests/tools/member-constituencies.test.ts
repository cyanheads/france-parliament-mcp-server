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
  selectors?: Record<string, string | number | boolean>;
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
  const { notices, effective_limit, selectors, ...body } = expected;
  expect(JSON.parse(json)).toMatchObject(body);
  const text = JSON.stringify(result.content);
  for (const notice of notices ?? []) expect(text).toContain(notice);
  if (effective_limit !== undefined)
    expect(text).toContain(`effective_limit:** ${effective_limit}`);
  if (selectors !== undefined) {
    for (const [key, value] of Object.entries(selectors)) {
      expect(text).toContain(`\\"${key}\\":${JSON.stringify(JSON.stringify(value)).slice(1, -1)}`);
    }
  }
  return result;
}

describe('Sénat constituency selectors', () => {
  toolSnapshot();

  beforeEach(() =>
    editToolSnapshot((db) => {
      const insertSenat = db.prepare(`INSERT INTO members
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
        ['12355A', 'Allier Sénateur', 'current', 'Allier'],
        ['12356A', 'Ariège Sénateur', 'current', 'Ariège'],
      ] as const) {
        insertSenat.run(id, name, status, label, label);
      }
      const insertAssemblee = db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,department,constituency,detail)
        VALUES ('fixture','v1','assemblee',?,?,?,?,?,?)`);
      for (const [id, name, status, department, constituency, code] of [
        ['PA21', 'Ain Député', 'current', 'Ain', '2', '01'],
        ['PA22', 'Allier Député', 'current', 'Allier', '1', '03'],
        ['PA23', 'Ariège Député', 'current', 'Ariège', '1', '09'],
        ['PA24', 'Corse Député', 'current', 'Corse-du-Sud', '1', '2A'],
        ['PA25', 'Étranger Député', 'current', 'Français établis hors de France', '10', '099'],
        ['PA26', 'Ancien Étranger Député', 'former', 'Français établis hors de France', '1', '099'],
        ['PA27', 'Nord Première Circo', 'current', 'Nord', '1', '59'],
      ] as const) {
        insertAssemblee.run(
          id,
          name,
          status,
          department,
          constituency,
          JSON.stringify({ department_code: code }),
        );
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

  it('matches overseas selectors 99 and 099 identically across both chambers while preserving department_code and selector echo', async () => {
    const currentOverseas = [
      expect.objectContaining({ id: 'PA25', chamber: 'assemblee', department_code: '099' }),
      expect.objectContaining({ id: '12352A', chamber: 'senat', department_code: null }),
    ];
    for (const department of ['99', '099', ' 099 ']) {
      const trimmed = department.trim();
      await search(
        { department, status: 'current' },
        {
          items: currentOverseas,
          total: 2,
          next_offset: null,
          selectors: { department: trimmed, status: 'current' },
        },
      );
      await search(
        { department, chamber: 'assemblee', status: 'current' },
        {
          items: [
            expect.objectContaining({ id: 'PA25', chamber: 'assemblee', department_code: '099' }),
          ],
          total: 1,
          selectors: { department: trimmed, chamber: 'assemblee', status: 'current' },
        },
      );
      await search(
        { department, chamber: 'senat', status: 'current' },
        {
          items: [
            expect.objectContaining({ id: '12352A', chamber: 'senat', department_code: null }),
          ],
          total: 1,
          selectors: { department: trimmed, chamber: 'senat', status: 'current' },
        },
      );
    }

    await search(
      { department: '99', limit: 2, offset: 0 },
      {
        items: currentOverseas,
        total: 3,
        next_offset: 2,
        selectors: { department: '99' },
      },
    );
    await search(
      { department: '099', limit: 2, offset: 2 },
      {
        items: [
          expect.objectContaining({
            id: 'PA26',
            chamber: 'assemblee',
            status: 'former',
            department_code: '099',
          }),
        ],
        total: 3,
        next_offset: null,
        selectors: { department: '099' },
      },
    );
  });

  it('normalizes single-digit department codes 1–9 across both chambers without matching Assemblée constituency numbers', async () => {
    for (const [unpadded, padded, senatId, assembleeId] of [
      ['1', '01', '12354A', 'PA21'],
      ['3', '03', '12355A', 'PA22'],
      ['9', '09', '12356A', 'PA23'],
    ] as const) {
      const expectedItems = [
        expect.objectContaining({ id: assembleeId, chamber: 'assemblee', department_code: padded }),
        expect.objectContaining({ id: senatId, chamber: 'senat', department_code: padded }),
      ];
      await search(
        { department: unpadded },
        {
          items: expectedItems,
          total: 2,
          selectors: { department: unpadded },
        },
      );
      await search(
        { department: padded },
        {
          items: expectedItems,
          total: 2,
          selectors: { department: padded },
        },
      );
    }
  });

  it('gives recovery for unknown, over-padded, or malformed department codes across both chambers', async () => {
    for (const department of ['075', '009', '003', '00000', '0', '00', '0099', '2A!']) {
      await search(
        { chamber: 'senat', department },
        {
          items: [],
          total: 0,
          notices: ['Try a Sénat constituency name or code, or broaden the other filters.'],
        },
      );
      await search(
        { chamber: 'assemblee', department },
        {
          items: [],
          total: 0,
          notices: [
            'Try a department name or code, or broaden the other filters. Former deputies outside the 17th legislature roster are absent.',
          ],
        },
      );
      await search(
        { department },
        {
          items: [],
          total: 0,
          notices: ['Try a department or constituency name or code, or broaden the other filters.'],
        },
      );
    }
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
