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

  it('treats blank group, department and committee selectors as omitted', async () => {
    const unfiltered = await runToolContract(searchMembersTool, { limit: 100 });
    expect(unfiltered.isError).toBeFalsy();
    const total = Number(Reflect.get(unfiltered.structuredContent ?? {}, 'total'));
    expect(total).toBeGreaterThan(0);
    for (const input of [
      { group: '' },
      { group: '   ' },
      { department: '' },
      { department: '   ' },
      { committee: '' },
      { committee: '   ' },
    ]) {
      await search({ ...input, limit: 100 }, { items: expect.any(Array), total });
    }
  });

  it('resolves recognized full department and overseas names to exact codes without colliding', async () => {
    await editToolSnapshot((db) => {
      const insertSenat = db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,department,constituency)
        VALUES ('fixture','v1','senat',?,?,?,?,?)`);
      for (const [id, name, status, label] of [
        ['20001A', 'Charente Sénateur', 'current', 'Charente'],
        ['20002A', 'Charente-Maritime Sénateur', 'current', 'Charente-Maritime'],
        ['20003A', 'Loire Sénateur', 'current', 'Loire'],
        ['20004A', 'Loire-Atlantique Ancien', 'former', 'Loire-Atlantique'],
        ['20005A', 'Indre-et-Loire Sénateur', 'current', 'Indre-et-Loire'],
        ['20006A', 'Côtes-du-Nord Ancien', 'former', 'Côtes-du-Nord'],
        ['20007A', 'Oise Sénateur', 'current', 'Oise'],
        ['20008A', "Val-d'Oise Sénateur", 'current', "Val-d'Oise"],
        ['20009A', 'Seine-et-Oise Ancien', 'former', 'Seine-et-Oise'],
        ['20010A', 'Bouches-du-Rhône Sénateur', 'current', 'Bouches-du-Rhône'],
        ['20011A', 'La Réunion Sénateur', 'current', 'La Réunion'],
        ['20012A', 'Saint-Barthélemy Sénateur', 'current', 'Saint-Barthélemy'],
        ['20013A', 'Saint-Martin Sénateur', 'current', 'Saint-Martin'],
        ['20014A', "Côte-d'Or Sénateur", 'current', "Côte-d'Or"],
        ['20015A', "Côtes-d'Armor Sénateur", 'current', "Côtes-d'Armor"],
        ['20016A', 'Alpes-de-Haute-Provence Sénateur', 'current', 'Alpes-de-Haute-Provence'],
        ['20017A', 'Hautes-Alpes Sénateur', 'current', 'Hautes-Alpes'],
        ['20018A', 'Bas-Rhin Sénateur', 'current', 'Bas-Rhin'],
        ['20019A', 'Haut-Rhin Sénateur', 'current', 'Haut-Rhin'],
        ['20020A', 'Pyrénées-Atlantiques Sénateur', 'current', 'Pyrénées-Atlantiques'],
        ['20021A', 'Hautes-Pyrénées Sénateur', 'current', 'Hautes-Pyrénées'],
        ['20022A', 'Haute-Corse Sénateur', 'current', 'Haute-Corse'],
        ['20023A', 'Seine-Maritime Sénateur', 'current', 'Seine-Maritime'],
      ] as const) {
        insertSenat.run(id, name, status, label, label);
      }
      const insertAssemblee = db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,department,constituency,detail)
        VALUES ('fixture','v1','assemblee',?,?,?,?,?,?)`);
      for (const [id, name, status, department, constituency, code] of [
        ['PA41', 'Charente Député', 'current', 'Charente', '1', '16'],
        ['PA42', 'Charente-Maritime Député', 'current', 'Charente-Maritime', '1', '17'],
        ['PA43', 'Loire Député', 'current', 'Loire', '1', '42'],
        ['PA44', 'Loire-Atlantique Député', 'current', 'Loire-Atlantique', '1', '44'],
        ['PA45', 'Bouches-du-Rhône Député', 'current', 'Bouches-du-Rhône', '1', '13'],
        ['PA46', 'Réunion Député', 'current', 'Réunion', '1', '974'],
        ['PA47', 'Wallis Député', 'current', 'Wallis-et-Futuna', '1', '986'],
        [
          'PA48',
          'Saint-Barthélemy et Saint-Martin Député',
          'current',
          'Saint-Barthélemy et Saint-Martin',
          '1',
          '977',
        ],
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
    });

    // Colliding full department names match the exact same delegation as their INSEE code.
    await search(
      { department: 'Charente' },
      {
        items: [
          expect.objectContaining({ id: 'PA41', department_code: '16' }),
          expect.objectContaining({ id: '20001A', department_code: '16' }),
        ],
        total: 2,
      },
    );
    await search(
      { department: '16' },
      {
        items: [
          expect.objectContaining({ id: 'PA41', department_code: '16' }),
          expect.objectContaining({ id: '20001A', department_code: '16' }),
        ],
        total: 2,
      },
    );
    await search(
      { department: 'charente maritime' },
      {
        items: [
          expect.objectContaining({ id: 'PA42', department_code: '17' }),
          expect.objectContaining({ id: '20002A', department_code: '17' }),
        ],
        total: 2,
      },
    );
    await search(
      { department: 'Loire' },
      {
        items: [
          expect.objectContaining({ id: 'PA43', department_code: '42' }),
          expect.objectContaining({ id: '20003A', department_code: '42' }),
        ],
        total: 2,
      },
    );
    // Combined filter yielding zero results must not fall back to compound Loire-* delegations.
    await search({ department: 'Loire', status: 'former' }, { items: [], total: 0 });
    await search(
      { department: 'Nord' },
      {
        items: [expect.objectContaining({ id: 'PA27', department_code: '59' })],
        total: 1,
      },
    );
    await search(
      { department: 'Oise' },
      {
        items: [expect.objectContaining({ id: '20007A', department_code: '60' })],
        total: 1,
      },
    );
    await search(
      { department: 'Rhône' },
      {
        items: [expect.objectContaining({ id: 'PA10', department_code: '69' })],
        total: 1,
      },
    );

    // Accent, case, hyphen and apostrophe folding still resolve full names.
    await search(
      { department: 'cote d or' },
      { items: [expect.objectContaining({ id: '20014A', department_code: '21' })], total: 1 },
    );
    await search(
      { department: 'cotes d armor' },
      { items: [expect.objectContaining({ id: '20015A', department_code: '22' })], total: 1 },
    );
    await search(
      { department: 'VAL D OISE' },
      { items: [expect.objectContaining({ id: '20008A', department_code: '95' })], total: 1 },
    );

    // Cross-chamber overseas spelling symmetry.
    const reunion = [
      expect.objectContaining({ id: '20011A', chamber: 'senat', department_code: '974' }),
      expect.objectContaining({ id: 'PA46', chamber: 'assemblee', department_code: '974' }),
    ];
    for (const department of ['La Réunion', 'Réunion', 'reunion', '974']) {
      await search({ department }, { items: reunion, total: 2 });
    }
    const wallis = [
      expect.objectContaining({ id: 'PA47', chamber: 'assemblee', department_code: '986' }),
      expect.objectContaining({ id: '12351A', chamber: 'senat', department_code: '986' }),
    ];
    for (const department of ['Îles Wallis et Futuna', 'Wallis-et-Futuna', '986']) {
      await search({ department }, { items: wallis, total: 2 });
    }
    await search(
      { department: 'Français établis hors de France', status: 'current' },
      {
        items: [
          expect.objectContaining({ id: 'PA25', chamber: 'assemblee', department_code: '099' }),
          expect.objectContaining({ id: '12352A', chamber: 'senat', department_code: null }),
        ],
        total: 2,
      },
    );

    // Saint-Martin (978) keeps Assemblée's joint 977 seat alongside Sénat 978; Saint-Barthélemy (977) excludes Sénat 978.
    const saintMartin = [
      expect.objectContaining({ id: 'PA48', chamber: 'assemblee', department_code: '977' }),
      expect.objectContaining({ id: '20013A', chamber: 'senat', department_code: '978' }),
    ];
    for (const department of ['Saint-Martin', '978']) {
      await search({ department }, { items: saintMartin, total: 2 });
    }
    const saintBarthelemy = [
      expect.objectContaining({ id: 'PA48', chamber: 'assemblee', department_code: '977' }),
      expect.objectContaining({ id: '20012A', chamber: 'senat', department_code: '977' }),
    ];
    for (const department of ['Saint-Barthélemy', '977']) {
      await search({ department }, { items: saintBarthelemy, total: 2 });
    }
    await search(
      { department: 'Saint-Barthélemy et Saint-Martin' },
      {
        items: [
          expect.objectContaining({ id: 'PA48', chamber: 'assemblee', department_code: '977' }),
        ],
        total: 1,
      },
    );

    // Unrecognized partial and historical names remain on word matching.
    await search({ department: 'Alpes' }, { items: expect.any(Array), total: 2 });
    await search({ department: 'Rhin' }, { items: expect.any(Array), total: 2 });
    await search({ department: 'Pyrénées' }, { items: expect.any(Array), total: 2 });
    await search({ department: 'Corse' }, { items: expect.any(Array), total: 4 });
    await search({ department: 'Seine' }, { items: expect.any(Array), total: 2 });
    await search(
      { department: 'Seine-et-Oise' },
      { items: [expect.objectContaining({ id: '20009A', department_code: null })], total: 1 },
    );
    await search(
      { department: 'Côtes-du-Nord' },
      { items: [expect.objectContaining({ id: '20006A', department_code: null })], total: 1 },
    );

    // Sparse Assemblée row with a full department name and null department_code still matches exact-code search.
    editToolSnapshot((db) => {
      db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,department,constituency,detail)
        VALUES ('fixture','v1','assemblee','PA99','Charente Sans Code','current','Charente','2','{}')`).run();
    });
    await search(
      { department: 'Charente', chamber: 'assemblee' },
      {
        items: [
          expect.objectContaining({ id: 'PA41', department_code: '16' }),
          expect.objectContaining({ id: 'PA99', department: 'Charente', department_code: null }),
        ],
        total: 2,
      },
    );
    await search(
      { department: '16', chamber: 'assemblee' },
      {
        items: [
          expect.objectContaining({ id: 'PA41', department_code: '16' }),
          expect.objectContaining({ id: 'PA99', department: 'Charente', department_code: null }),
        ],
        total: 2,
      },
    );
  });

  it('rejects punctuation-only group, department and committee selectors up front with field-specific recovery', async () => {
    for (const [field, value, hintFragment] of [
      ['group', '--', 'political group'],
      ['group', '-', 'political group'],
      ['group', '.', 'political group'],
      ['department', '-', 'constituency'],
      ['department', '--', 'constituency'],
      ['department', '.', 'constituency'],
      ['committee', '.', 'committee'],
      ['committee', '--', 'committee'],
      ['committee', '-', 'committee'],
    ] as const) {
      // Also verify rejection holds when another filter matches zero rows.
      for (const extra of [{}, { query: 'Introuvable' }]) {
        const result = await runToolContract(searchMembersTool, { ...extra, [field]: value });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            data: {
              field,
              reason: 'invalid_selector',
              recovery: { hint: expect.stringContaining(hintFragment) },
            },
          },
        });
        expect(result.structuredContent).not.toMatchObject({
          error: {
            data: {
              recovery: { hint: expect.stringContaining('searchable French name') },
            },
          },
        });
        const text = JSON.stringify(result.content);
        expect(text).toContain(hintFragment);
        expect(text).not.toContain('searchable French name');
      }
    }
  });
});
