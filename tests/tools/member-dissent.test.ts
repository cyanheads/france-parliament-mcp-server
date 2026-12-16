/** @fileoverview Member voting records and against-group filtering over a published mirror. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

function renderedJson(result: Awaited<ReturnType<typeof runToolContract>>): unknown {
  const body = result.content[0];
  if (body?.type !== 'text') throw new Error('Expected a text block.');
  const match = /^```json\n([^\n]+)\n```/.exec(body.text);
  if (!match?.[1]) throw new Error('Expected a fenced JSON object.');
  return JSON.parse(match[1]);
}

function checkPage(result: Awaited<ReturnType<typeof runToolContract>>, expected: object) {
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  expect(renderedJson(result)).toMatchObject(expected);
}

function checkNotice(result: Awaited<ReturnType<typeof runToolContract>>, message: string) {
  expect(result.structuredContent).toHaveProperty('notices', expect.arrayContaining([message]));
  expect(JSON.stringify(result.content)).toContain(message);
}

type Row = Record<string, unknown>;

/** Correction fields per row, keeping an absent corrected_position absent, identical on both surfaces. */
function correctionFields(result: Awaited<ReturnType<typeof runToolContract>>): Row[] {
  expect(result.isError).toBeFalsy();
  const pick = (rows: Row[]) =>
    rows.map(({ id, has_corrections, ...rest }) => ({
      id,
      has_corrections,
      ...(Object.hasOwn(rest, 'corrected_position')
        ? { corrected_position: rest.corrected_position }
        : {}),
    }));
  const structured = pick((result.structuredContent as { items: Row[] }).items);
  expect(pick((renderedJson(result) as { items: Row[] }).items)).toStrictEqual(structured);
  return structured;
}

describe('member departures from the group majority', () => {
  toolSnapshot();

  beforeEach(() =>
    editToolSnapshot((db) => {
      db.exec(`UPDATE vote_positions SET status='Président de séance', detail='{"status_code":"8"}'
        WHERE chamber='senat' AND member_id='12345A';`);
      const assemblyGroup = db.prepare(`INSERT INTO vote_groups
        (source_id,revision,chamber,vote_id,group_key,group_code,majority,provenance,pour,contre,abstention)
        VALUES ('fixture','v1','assemblee',?,'PO20','ECO','pour','published',?,?,?)`);
      const assemblyPosition = db.prepare(`INSERT INTO vote_positions
        (source_id,revision,chamber,vote_id,member_id,position,group_key,group_code,cause)
        VALUES ('fixture','v1','assemblee',?,'PA10','non_votant','PO20','ECO',?)`);
      for (const [number, cause] of [
        [24, 'PAN'],
        [23, null],
        [22, 'PSE'],
        [21, 'MG'],
      ] as const) {
        const id = `VTANR5L17V${number}`;
        assemblyGroup.run(id, 3, 0, 0);
        assemblyPosition.run(id, cause);
      }
      const assemblyVote = db.prepare(`INSERT INTO votes (source_id,revision,chamber,id,date)
        VALUES ('fixture','v1','assemblee',?,?)`);
      const recordedPosition = db.prepare(`INSERT INTO vote_positions
        (source_id,revision,chamber,vote_id,member_id,position,group_key,group_code)
        VALUES ('fixture','v1','assemblee',?,'PA795318',?,?,'ECO')`);
      for (const [number, position, pour, contre, abstention, groupKey] of [
        [29, 'contre', 2, 19, 0, 'PO20'],
        [28, 'pour', 2, 19, 0, 'PO20'],
        [27, 'contre', 1, 1, 0, 'PO20'],
        [26, 'contre', 0, 0, 0, 'PO20'],
        [25, 'contre', null, 3, 0, 'PO20'],
        [20, 'pour', 0, 0, 3, 'PO20'],
        [19, 'contre', 3, 0, 0, null],
      ] as const) {
        const id = `VTANR5L17V${number + 100}`;
        assemblyVote.run(id, `2026-10-${number}`);
        assemblyGroup.run(id, pour, contre, abstention);
        recordedPosition.run(id, position, groupKey);
      }
      db.exec(`INSERT INTO vote_corrections (source_id,revision,chamber,vote_id,ordinal,detail)
        VALUES ('fixture','v1','assemblee','VTANR5L17V129',0,'{"acteurRef":"PA720846","position":"contre"}');`);

      const senateVote = db.prepare(`INSERT INTO votes (source_id,revision,chamber,id,date)
        VALUES ('fixture','v1','senat',?,?)`);
      const senateGroup = db.prepare(`INSERT INTO vote_groups
        (source_id,revision,chamber,vote_id,group_key,group_code,majority,provenance,contre,non_votant)
        VALUES ('fixture','v1','senat',?,'ECO','ECO','contre','derived',3,1)`);
      const senatePosition = db.prepare(`INSERT INTO vote_positions
        (source_id,revision,chamber,vote_id,member_id,position,group_code,status,detail)
        VALUES ('fixture','v1','senat',?,'12345A','non_votant','ECO',?,?)`);
      const statuses = [
        ['8', 'Président de séance'],
        ['12', 'Déport'],
        ['9', 'Membre du gouvernement'],
        ['0', 'Sans statut'],
        ['10', 'Député'],
        ['11', 'Député européen'],
        [null, null],
      ];
      for (const [index, [code, status]] of statuses.entries()) {
        const id = `scr2024-${index + 10}`;
        senateVote.run(id, `2025-02-${index + 10}`);
        senateGroup.run(id);
        senatePosition.run(id, status ?? null, code ? JSON.stringify({ status_code: code }) : null);
      }

      const presidentPosition = db.prepare(`INSERT INTO vote_positions
        (source_id,revision,chamber,vote_id,member_id,position,group_code,status,detail)
        VALUES ('fixture','v1','senat',?,?,?,'ECO',?,?)`);
      for (const [id, member, date, position, code, status] of [
        ['scr2007-44', '77058M', '2007-11-29', 'non_votant', '0', 'Sans statut'],
        ['scr2007-301', '77058M', '2008-09-30', 'non_votant', '0', 'Sans statut'],
        ['scr2008-301', '77058M', '2008-10-01', 'non_votant', '0', 'Sans statut'],
        ['scr2008-302', '86034E', '2008-10-01', 'non_votant', '0', 'Sans statut'],
        ['scr2010-301', '86034E', '2011-09-30', 'non_votant', '0', 'Sans statut'],
        ['scr2011-301', '86034E', '2011-10-01', 'non_votant', '12', 'Déport'],
        ['scr2011-302', '98006P', '2011-10-01', 'non_votant', '12', 'Déport'],
        ['scr2013-301', '98006P', '2014-09-30', 'non_votant', '0', 'Sans statut'],
        ['scr2013-302', '86034E', '2014-09-30', 'non_votant', '0', 'Sans statut'],
        ['scr2014-301', '86034E', '2014-10-01', 'non_votant', null, null],
        ['scr2014-302', '86034E', null, 'non_votant', '0', 'Sans statut'],
        ['scr2015-179', '86034E', '2016-03-16', 'contre', '8', 'Président de séance'],
      ] as const) {
        senateVote.run(id, date);
        senateGroup.run(id);
        presidentPosition.run(
          id,
          member,
          position,
          status,
          code ? JSON.stringify({ status_code: code }) : null,
        );
      }
      db.exec(
        "UPDATE vote_groups SET majority='pour', contre=1, non_votant=0, pour=3 WHERE vote_id='scr2015-179';",
      );
    }),
  );

  it('keeps a recorded dissenting vote by the sitting president', async () => {
    const result = await runToolContract(searchVotesTool, {
      member_id: '12345A',
      against_group: true,
      position: 'pour',
      limit: 101,
    });
    checkPage(result, {
      items: [
        expect.objectContaining({
          id: 'scr2024-7',
          position: 'pour',
          status: 'Président de séance',
          group_majority: 'contre',
          majority_provenance: 'derived',
        }),
      ],
      total: 1,
      next_offset: null,
    });
    expect(result.structuredContent).toHaveProperty('effective_limit', 100);
    checkNotice(result, 'Requested limit 101 was reduced to 100.');
  });

  it('declares the recovery for a missing member selector', async () => {
    const result = await runToolContract(searchVotesTool, { against_group: true });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_selector' } },
    });
    expect(JSON.stringify(result.content)).toContain('Provide member_id');
  });

  it('excludes institutional Assemblée non-votes only from departures', async () => {
    const input = { chamber: 'assemblee', member_id: 'PA10', position: 'non_votant' } as const;
    checkPage(await runToolContract(searchVotesTool, { ...input, against_group: true }), {
      items: [expect.objectContaining({ id: 'VTANR5L17V23', cause: null })],
      total: 1,
      next_offset: null,
    });
    checkPage(await runToolContract(searchVotesTool, input), {
      items: [
        expect.objectContaining({ id: 'VTANR5L17V24', cause: 'PAN', group_majority: 'pour' }),
        expect.objectContaining({ id: 'VTANR5L17V23', cause: null }),
        expect.objectContaining({ id: 'VTANR5L17V22', cause: 'PSE' }),
        expect.objectContaining({ id: 'VTANR5L17V21', cause: 'MG' }),
      ],
      total: 4,
      next_offset: null,
    });
    const empty = await runToolContract(searchVotesTool, {
      ...input,
      from_date: '2025-01-24',
      against_group: true,
    });
    checkPage(empty, { items: [], total: 0, next_offset: null });
    checkNotice(
      empty,
      'Try the French vote title or broaden the dates. Some roll calls lack a dossier link.',
    );
  });

  it('preserves the Assemblée published majority and separate corrections', async () => {
    const search = await runToolContract(searchVotesTool, {
      member_id: 'PA795318',
      from_date: '2026-10-29',
    });
    checkPage(search, {
      items: [
        expect.objectContaining({
          id: 'VTANR5L17V129',
          position: 'contre',
          group_majority: 'pour',
          majority_provenance: 'published',
        }),
      ],
      total: 1,
    });
    checkPage(await runToolContract(getVoteTool, { id: 'VTANR5L17V129' }), {
      found: true,
      vote: {
        groups: [expect.objectContaining({ majority: 'pour', pour: 2, contre: 19, abstention: 0 })],
        corrections: [expect.objectContaining({ acteurRef: 'PA720846', position: 'contre' })],
      },
    });
  });

  it('filters Assemblée dissent by the counted plurality before counting and paging', async () => {
    const input = { member_id: 'PA795318', limit: 1 } as const;
    checkPage(await runToolContract(searchVotesTool, { ...input, against_group: true }), {
      items: [expect.objectContaining({ id: 'VTANR5L17V128', counted_majority: 'contre' })],
      total: 2,
      next_offset: 1,
    });
    checkPage(
      await runToolContract(searchVotesTool, { ...input, against_group: true, offset: 1 }),
      {
        items: [expect.objectContaining({ id: 'VTANR5L17V120', counted_majority: 'abstention' })],
        total: 2,
        next_offset: null,
      },
    );
    checkPage(
      await runToolContract(searchVotesTool, { ...input, against_group: true, offset: 2 }),
      {
        items: [],
        total: 2,
        next_offset: null,
      },
    );
    checkPage(await runToolContract(searchVotesTool, { member_id: input.member_id }), {
      items: [
        expect.objectContaining({ id: 'VTANR5L17V129', counted_majority: 'contre' }),
        expect.objectContaining({ id: 'VTANR5L17V128', counted_majority: 'contre' }),
        expect.objectContaining({ id: 'VTANR5L17V127', counted_majority: null }),
        expect.objectContaining({ id: 'VTANR5L17V126', counted_majority: null }),
        expect.objectContaining({ id: 'VTANR5L17V125', counted_majority: null }),
        expect.objectContaining({ id: 'VTANR5L17V120', counted_majority: 'abstention' }),
        expect.objectContaining({ id: 'VTANR5L17V119', counted_majority: null }),
      ],
      total: 7,
    });
    checkPage(await runToolContract(getVoteTool, { id: 'VTANR5L17V129' }), {
      found: true,
      vote: { groups: [expect.objectContaining({ majority: 'pour', counted_majority: 'contre' })] },
    });
  });

  it('applies the Sénat filter before counting and re-slicing pages', async () => {
    const input = { chamber: 'senat', member_id: '12345A', position: 'non_votant' } as const;
    const filtered = { ...input, against_group: true, limit: 1 };
    for (const [offset, [id, status, nextOffset]] of [
      ['scr2024-16', null, 1],
      ['scr2024-13', 'Sans statut', 2],
      ['scr2024-11', 'Déport', null],
    ].entries()) {
      checkPage(await runToolContract(searchVotesTool, { ...filtered, offset }), {
        items: [expect.objectContaining({ id, status, group_majority: 'contre' })],
        total: 3,
        next_offset: nextOffset,
      });
    }
    const past = await runToolContract(searchVotesTool, { ...filtered, offset: 3 });
    checkPage(past, { items: [], total: 3, next_offset: null });
    checkNotice(past, 'The offset is past the last match. Start again at offset 0.');
    checkPage(
      await runToolContract(searchVotesTool, {
        ...input,
        from_date: '2025-02-10',
        to_date: '2025-02-10',
      }),
      {
        items: [expect.objectContaining({ id: 'scr2024-10', status: 'Président de séance' })],
        total: 1,
        next_offset: null,
      },
    );
  });

  it('preserves ordinary member records and vote detail for a Senate president', async () => {
    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '77058M',
        from_date: '2007-11-29',
        to_date: '2007-11-29',
      }),
      {
        items: [
          expect.objectContaining({
            id: 'scr2007-44',
            position: 'non_votant',
            status: 'Sans statut',
            group_majority: 'contre',
          }),
        ],
        total: 1,
      },
    );
    checkPage(await runToolContract(getVoteTool, { id: 'scr2007-44' }), {
      found: true,
      vote: {
        groups: [expect.objectContaining({ majority: 'contre', contre: 3, non_votant: 1 })],
        positions: [
          expect.objectContaining({
            member_id: '77058M',
            position: 'non_votant',
            status: 'Sans statut',
          }),
        ],
      },
    });
  });

  it('uses the member dissent rules for named positions on a single vote', async () => {
    for (const id of [
      'VTANR5L17V24', // PAN
      'VTANR5L17V22', // PSE
      'VTANR5L17V21', // MG
      'VTANR5L17V127', // tied
      'VTANR5L17V126', // no positive count
      'VTANR5L17V125', // incomplete count
      'VTANR5L17V119', // anonymous block
      'scr2024-10', // president of the sitting
      'scr2024-12', // government member
      'scr2024-14', // deputy
      'scr2024-15', // MEP
      'scr2007-44', // Senate president with an unclassified non-vote
    ]) {
      checkPage(await runToolContract(getVoteTool, { id, against_group: true }), {
        vote: { positions: [], positions_total: 0 },
      });
    }
    for (const [id, member_id, position] of [
      ['VTANR5L17V23', 'PA10', 'non_votant'],
      ['scr2024-11', '12345A', 'non_votant'],
      ['scr2011-301', '86034E', 'non_votant'],
      ['scr2015-179', '86034E', 'contre'],
    ]) {
      checkPage(await runToolContract(getVoteTool, { id, against_group: true }), {
        vote: { positions_total: 1, positions: [{ member_id, position }] },
      });
    }
  });

  it('keeps an actual dissenting vote by a Senate president', async () => {
    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '86034E',
        against_group: true,
        position: 'contre',
      }),
      {
        items: [
          expect.objectContaining({
            id: 'scr2015-179',
            status: 'Président de séance',
            group_majority: 'pour',
          }),
        ],
        total: 1,
      },
    );
  });

  it('excludes only dated non-votes within each Senate presidency before paging', async () => {
    const filtered = { chamber: 'senat', against_group: true, position: 'non_votant' } as const;
    checkPage(await runToolContract(searchVotesTool, { ...filtered, member_id: '77058M' }), {
      items: [expect.objectContaining({ id: 'scr2008-301' })],
      total: 1,
      next_offset: null,
    });
    checkPage(await runToolContract(searchVotesTool, { ...filtered, member_id: '98006P' }), {
      items: [],
      total: 0,
      next_offset: null,
    });
    for (const [offset, id] of ['scr2013-302', 'scr2011-301', 'scr2014-302'].entries()) {
      checkPage(
        await runToolContract(searchVotesTool, {
          ...filtered,
          member_id: '86034E',
          offset,
          limit: 1,
        }),
        {
          items: [expect.objectContaining({ id })],
          total: 3,
          next_offset: offset < 2 ? offset + 1 : null,
        },
      );
    }
    checkPage(
      await runToolContract(searchVotesTool, {
        ...filtered,
        member_id: '86034E',
        offset: 3,
        limit: 1,
      }),
      { items: [], total: 3, next_offset: null },
    );
  });

  it('excludes Non inscrits (NI) from against_group in both chambers while preserving ordinary records and tallies', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,date,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V10106','2026-11-24','adopted','ordinaire'),
          ('fixture','v1','senat','scr2026-100','2026-06-10','adopted',NULL),
          ('fixture','v1','senat','scr2026-101','2026-06-11','adopted',NULL),
          ('fixture','v1','senat','scr2026-204','2026-11-29','adopted',NULL);
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,label,majority,provenance,pour,contre,abstention,non_votant) VALUES
          ('fixture','v1','assemblee','VTANR5L17V10106','PO840056:11','NI','Non inscrit','abstention','published',1,1,4,0),
          ('fixture','v1','senat','scr2026-100','RTLI','RTLI',NULL,'pour','derived',10,2,0,0),
          ('fixture','v1','senat','scr2026-101','RTLI','RTLI',NULL,'pour','derived',11,1,0,0),
          ('fixture','v1','senat','scr2026-204','NI','NI',NULL,'pour','derived',3,0,0,1);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_key,group_code,status,detail) VALUES
          ('fixture','v1','assemblee','VTANR5L17V10106','PA720100','contre','PO840056:11','NI',NULL,NULL),
          ('fixture','v1','senat','scr2026-100','21070E','contre',NULL,'RTLI','Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2026-101','21070E','abstention',NULL,'RTLI','Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2026-204','21070E','non_votant',NULL,'NI','Sans statut','{"status_code":"0"}');
      `);
    });

    const anDissent = await runToolContract(searchVotesTool, {
      member_id: 'PA720100',
      against_group: true,
    });
    checkPage(anDissent, { items: [], total: 0, next_offset: null });

    checkPage(await runToolContract(searchVotesTool, { member_id: 'PA720100' }), {
      items: [
        expect.objectContaining({
          id: 'VTANR5L17V10106',
          position: 'contre',
          group_code: 'NI',
          group_majority: 'abstention',
          counted_majority: 'abstention',
        }),
      ],
      total: 1,
      next_offset: null,
    });

    checkPage(await runToolContract(getVoteTool, { id: 'VTANR5L17V10106' }), {
      found: true,
      vote: {
        groups: [
          expect.objectContaining({
            group_code: 'NI',
            majority: 'abstention',
            counted_majority: 'abstention',
            abstention: 4,
          }),
        ],
      },
    });

    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '21070E',
        against_group: true,
        from_date: '2026-11-01',
      }),
      { items: [], total: 0, next_offset: null },
    );

    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '21070E',
        against_group: true,
        limit: 1,
        offset: 0,
      }),
      {
        items: [expect.objectContaining({ id: 'scr2026-101', group_code: 'RTLI' })],
        total: 2,
        next_offset: 1,
      },
    );
    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '21070E',
        against_group: true,
        limit: 1,
        offset: 1,
      }),
      {
        items: [expect.objectContaining({ id: 'scr2026-100', group_code: 'RTLI' })],
        total: 2,
        next_offset: null,
      },
    );
    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '21070E',
        against_group: true,
        limit: 1,
        offset: 2,
      }),
      { items: [], total: 2, next_offset: null },
    );

    checkPage(
      await runToolContract(searchVotesTool, {
        member_id: '21070E',
        from_date: '2026-11-01',
      }),
      {
        items: [
          expect.objectContaining({
            id: 'scr2026-204',
            position: 'non_votant',
            group_code: 'NI',
            group_majority: 'pour',
          }),
        ],
        total: 1,
        next_offset: null,
      },
    );

    checkPage(await runToolContract(getVoteTool, { id: 'scr2026-204' }), {
      found: true,
      vote: {
        groups: [
          expect.objectContaining({
            group_code: 'NI',
            majority: 'pour',
            pour: 3,
            non_votant: 1,
          }),
        ],
      },
    });
  });

  it('omits dissent evaluability fields when against_group is omitted or false', async () => {
    for (const args of [
      { member_id: 'PA795318' },
      { member_id: 'PA795318', against_group: false },
    ] as const) {
      const result = await runToolContract(searchVotesTool, args);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).not.toHaveProperty('comparable_positions');
      expect(result.structuredContent).not.toHaveProperty('not_comparable_positions');
      const rendered = renderedJson(result);
      expect(rendered).not.toHaveProperty('comparable_positions');
      expect(rendered).not.toHaveProperty('not_comparable_positions');
    }
  });

  it('reports comparable and not-comparable counts and notices on member dissent searches across pages and filters', async () => {
    // PA795318 has 7 positions in beforeEach: 3 comparable (129 conformist, 128 & 120 dissent)
    // and 4 not comparable (127 tied, 126 zero, 125 incomplete, 119 anonymous PO0).
    for (const offset of [0, 1, 2]) {
      const res = await runToolContract(searchVotesTool, {
        member_id: 'PA795318',
        against_group: true,
        limit: 1,
        offset,
      });
      checkPage(res, {
        total: 2,
        comparable_positions: 3,
        not_comparable_positions: 4,
      });
      expect(res.structuredContent).toHaveProperty(
        'notices',
        expect.arrayContaining([expect.stringContaining('3 comparable')]),
      );
      expect(JSON.stringify(res.content)).toContain('4 eligible positions could not be compared');
    }

    // Filter to only not-comparable votes (125, 126, 127) -> zero comparable notice + empty notice.
    const noneComparable = await runToolContract(searchVotesTool, {
      member_id: 'PA795318',
      against_group: true,
      from_date: '2026-10-25',
      to_date: '2026-10-27',
    });
    checkPage(noneComparable, {
      items: [],
      total: 0,
      next_offset: null,
      comparable_positions: 0,
      not_comparable_positions: 3,
    });
    expect(noneComparable.structuredContent).toHaveProperty(
      'notices',
      expect.arrayContaining([
        expect.stringContaining('0 comparable'),
        'Try the French vote title or broaden the dates. Some roll calls lack a dossier link.',
      ]),
    );
    expect(JSON.stringify(noneComparable.content)).toContain('0 comparable');

    // Position filter scoping on against_group search
    const contreOnly = await runToolContract(searchVotesTool, {
      member_id: 'PA795318',
      position: 'contre',
      against_group: true,
    });
    checkPage(contreOnly, {
      items: [],
      total: 0,
      comparable_positions: 1,
      not_comparable_positions: 4,
    });
    expect(contreOnly.structuredContent).toHaveProperty(
      'notices',
      expect.arrayContaining([
        expect.stringContaining('1 comparable position; 4 eligible positions'),
      ]),
    );

    // Filter to only comparable votes (128, 129) -> not_comparable_positions: 0 and NO evaluability notice.
    const allComparable = await runToolContract(searchVotesTool, {
      member_id: 'PA795318',
      against_group: true,
      from_date: '2026-10-28',
      to_date: '2026-10-29',
    });
    checkPage(allComparable, {
      total: 1,
      comparable_positions: 2,
      not_comparable_positions: 0,
    });
    expect(
      (allComparable.structuredContent as { notices: string[] }).notices.some((n) =>
        n.includes('comparable'),
      ),
    ).toBe(false);

    // Member search across PO0 votes, dated NI, institutional non-vote, and NULL position.
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,date,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V490','2024-12-02','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V489','2024-12-02','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V491','2024-12-02','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V492','2024-12-02','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V493','2024-12-02','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V494','2024-12-02','rejected','ordinaire');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,majority,provenance,pour,contre,abstention) VALUES
          ('fixture','v1','assemblee','VTANR5L17V490','PO845407:0','EPR','contre','published',0,5,0),
          ('fixture','v1','assemblee','VTANR5L17V493','PO845407:0','EPR','contre','published',0,5,0),
          ('fixture','v1','assemblee','VTANR5L17V494','PO845407:0','EPR','contre','published',0,5,0);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_key,group_code,cause) VALUES
          ('fixture','v1','assemblee','VTANR5L17V490','PA267200','contre','PO845407:0','EPR',NULL),
          ('fixture','v1','assemblee','VTANR5L17V489','PA267200','contre',NULL,'EPR',NULL),
          ('fixture','v1','assemblee','VTANR5L17V491','PA267200','contre',NULL,'NI',NULL),
          ('fixture','v1','assemblee','VTANR5L17V492','PA267200','contre',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V493','PA267200','non_votant','PO845407:0','EPR','PAN'),
          ('fixture','v1','assemblee','VTANR5L17V494','PA267200',NULL,'PO845407:0','EPR',NULL);
      `);
    });
    // Eligible: 490 (comparable), 489 (PO0 dated EPR -> not comparable), 492 (PO0 null group -> not comparable),
    // 494 (NULL position -> not comparable). Excluded: 491 (PO0 dated NI), 493 (PAN non-vote).
    const po0Search = await runToolContract(searchVotesTool, {
      member_id: 'PA267200',
      against_group: true,
      from_date: '2024-12-02',
      to_date: '2024-12-02',
    });
    checkPage(po0Search, {
      items: [],
      total: 0,
      next_offset: null,
      comparable_positions: 1,
      not_comparable_positions: 3,
    });
    expect(po0Search.structuredContent).toHaveProperty(
      'notices',
      expect.arrayContaining([
        expect.stringContaining('1 comparable position; 3 eligible positions'),
      ]),
    );
    expect(JSON.stringify(po0Search.content)).toContain(
      '1 comparable position; 3 eligible positions',
    );
  });

  describe('published corrections on search rows', () => {
    /**
     * PA795318 (recorded positions from the outer fixture): 129 contre with another deputy's
     * correction, 128 pour corrected to contre, 127 contre uncorrected, 126 contre with a
     * dysfonctionnement non-vote, 125 contre with conflicting entries, 120 pour with an entry of no
     * canonical position, 119 contre beside an entry naming no deputy. PA10 (bridged to Sénat
     * 12345A): 25 uncorrected, 24 non_votant with two pour entries, 23 non_votant with its own entry
     * beside one naming no deputy, 22 non_votant with another deputy's entry, 21 uncorrected.
     */
    beforeEach(() =>
      editToolSnapshot((db) => {
        db.exec(`INSERT INTO vote_corrections (source_id,revision,chamber,vote_id,ordinal,detail) VALUES
          ('fixture','v1','assemblee','VTANR5L17V128',0,'{"acteurRef":"PA795318","source_position":"contres","position":"contre"}'),
          ('fixture','v1','assemblee','VTANR5L17V126',0,'{"acteurRef":"PA720846","source_position":"dysfonctionnement.pour","position":"pour"}'),
          ('fixture','v1','assemblee','VTANR5L17V126',1,'{"acteurRef":"PA795318","source_position":"dysfonctionnement.nonVotantsVolontaires","position":"non_votant"}'),
          ('fixture','v1','assemblee','VTANR5L17V125',0,'{"acteurRef":"PA795318","source_position":"pours","position":"pour"}'),
          ('fixture','v1','assemblee','VTANR5L17V125',1,'{"acteurRef":"PA795318","source_position":"abstentions","position":"abstention"}'),
          ('fixture','v1','assemblee','VTANR5L17V120',0,'{"acteurRef":"PA795318","source_position":"inconnus","position":null}'),
          ('fixture','v1','assemblee','VTANR5L17V119',0,'{"acteurRef":"PA720846","source_position":"pours","position":"pour"}'),
          ('fixture','v1','assemblee','VTANR5L17V119',1,'{"dysfonctionnement":{"inattendu":"valeur"}}'),
          ('fixture','v1','assemblee','VTANR5L17V24',0,'{"acteurRef":"PA10","source_position":"pours","position":"pour"}'),
          ('fixture','v1','assemblee','VTANR5L17V24',1,'{"acteurRef":"PA10","source_position":"dysfonctionnement.pour","position":"pour"}'),
          ('fixture','v1','assemblee','VTANR5L17V23',0,'{"acteurRef":"PA10","source_position":"contres","position":"contre"}'),
          ('fixture','v1','assemblee','VTANR5L17V23',1,'{"nonVotants":{"inattendu":"valeur"}}'),
          ('fixture','v1','assemblee','VTANR5L17V22',0,'{"acteurRef":"PA11","source_position":"contres","position":"contre"}'),
          ('fixture','v1','senat','scr2024-11',0,'{"text":"Lors de la séance, M. Exemple a fait savoir qu’il aurait souhaité voter contre.","official_url":"https://www.senat.fr/scrutin-public/2024/scr2024-11.html"}');`);
      }),
    );

    it('keeps recorded positions, totals and filter selection when a correction names the member', async () => {
      checkPage(await runToolContract(searchVotesTool, { member_id: 'PA795318' }), {
        items: [
          expect.objectContaining({ id: 'VTANR5L17V129', position: 'contre' }),
          expect.objectContaining({ id: 'VTANR5L17V128', position: 'pour' }),
          expect.objectContaining({ id: 'VTANR5L17V127', position: 'contre' }),
          expect.objectContaining({ id: 'VTANR5L17V126', position: 'contre' }),
          expect.objectContaining({ id: 'VTANR5L17V125', position: 'contre' }),
          expect.objectContaining({ id: 'VTANR5L17V120', position: 'pour' }),
          expect.objectContaining({ id: 'VTANR5L17V119', position: 'contre' }),
        ],
        total: 7,
        next_offset: null,
      });
      checkPage(
        await runToolContract(searchVotesTool, { member_id: 'PA795318', position: 'contre' }),
        {
          items: ['129', '127', '126', '125', '119'].map((n) =>
            expect.objectContaining({ id: `VTANR5L17V${n}`, position: 'contre' }),
          ),
          total: 5,
        },
      );
      checkPage(
        await runToolContract(searchVotesTool, { member_id: 'PA795318', against_group: true }),
        {
          items: [
            expect.objectContaining({
              id: 'VTANR5L17V128',
              position: 'pour',
              counted_majority: 'contre',
            }),
            expect.objectContaining({ id: 'VTANR5L17V120', position: 'pour' }),
          ],
          total: 2,
          comparable_positions: 3,
          not_comparable_positions: 4,
        },
      );
      checkPage(await runToolContract(getVoteTool, { id: 'VTANR5L17V128' }), {
        vote: {
          groups: [expect.objectContaining({ pour: 2, contre: 19, abstention: 0 })],
          positions: [expect.objectContaining({ member_id: 'PA795318', position: 'pour' })],
          corrections: [expect.objectContaining({ acteurRef: 'PA795318', position: 'contre' })],
        },
      });
    });

    it('flags corrected votes and reports the member’s own Assemblée correction beside the record', async () => {
      expect(
        correctionFields(await runToolContract(searchVotesTool, { member_id: 'PA795318' })),
      ).toStrictEqual([
        { id: 'VTANR5L17V129', has_corrections: true, corrected_position: null },
        { id: 'VTANR5L17V128', has_corrections: true, corrected_position: 'contre' },
        { id: 'VTANR5L17V127', has_corrections: false, corrected_position: null },
        { id: 'VTANR5L17V126', has_corrections: true, corrected_position: 'non_votant' },
        { id: 'VTANR5L17V125', has_corrections: true },
        { id: 'VTANR5L17V120', has_corrections: true },
        { id: 'VTANR5L17V119', has_corrections: true },
      ]);

      // The lookup runs on each re-sliced page, through the last page and past the end.
      const pages: Row[][] = [];
      for (const offset of [0, 2, 4, 6, 7]) {
        const result = await runToolContract(searchVotesTool, {
          member_id: 'PA795318',
          limit: 2,
          offset,
        });
        checkPage(result, { total: 7, next_offset: offset + 2 < 7 ? offset + 2 : null });
        pages.push(correctionFields(result));
      }
      expect(pages).toStrictEqual([
        [
          { id: 'VTANR5L17V129', has_corrections: true, corrected_position: null },
          { id: 'VTANR5L17V128', has_corrections: true, corrected_position: 'contre' },
        ],
        [
          { id: 'VTANR5L17V127', has_corrections: false, corrected_position: null },
          { id: 'VTANR5L17V126', has_corrections: true, corrected_position: 'non_votant' },
        ],
        [
          { id: 'VTANR5L17V125', has_corrections: true },
          { id: 'VTANR5L17V120', has_corrections: true },
        ],
        [{ id: 'VTANR5L17V119', has_corrections: true }],
        [],
      ]);

      const dissent = await runToolContract(searchVotesTool, {
        member_id: 'PA795318',
        against_group: true,
        include_groups: true,
      });
      expect(correctionFields(dissent)).toStrictEqual([
        { id: 'VTANR5L17V128', has_corrections: true, corrected_position: 'contre' },
        { id: 'VTANR5L17V120', has_corrections: true },
      ]);
      checkPage(dissent, {
        items: [
          expect.objectContaining({ position: 'pour', groups: [expect.anything()] }),
          expect.objectContaining({ position: 'pour', groups: [expect.anything()] }),
        ],
        total: 2,
        comparable_positions: 3,
        not_comparable_positions: 4,
      });

      expect(
        correctionFields(
          await runToolContract(searchVotesTool, {
            member_id: 'PA795318',
            from_date: '2030-01-01',
          }),
        ),
      ).toStrictEqual([]);
    });

    it('settles a linked member’s Assemblée rows and leaves Sénat rows without corrected_position', async () => {
      expect(
        correctionFields(
          await runToolContract(searchVotesTool, { member_id: 'PA10', to_date: '2025-02-11' }),
        ),
      ).toStrictEqual([
        { id: 'scr2024-11', has_corrections: true },
        { id: 'scr2024-10', has_corrections: false },
        { id: 'scr2024-7', has_corrections: true },
        { id: 'VTANR5L17V25', has_corrections: false, corrected_position: null },
        { id: 'VTANR5L17V24', has_corrections: true, corrected_position: 'pour' },
        { id: 'VTANR5L17V23', has_corrections: true },
        { id: 'VTANR5L17V22', has_corrections: true, corrected_position: null },
        { id: 'VTANR5L17V21', has_corrections: false, corrected_position: null },
      ]);
      checkPage(
        await runToolContract(searchVotesTool, { member_id: 'PA10', from_date: '2025-01-24' }),
        {
          items: expect.arrayContaining([
            expect.objectContaining({ id: 'VTANR5L17V24', position: 'non_votant', cause: 'PAN' }),
          ]),
        },
      );
    });

    it('flags every row of a search without member_id and omits corrected_position', async () => {
      expect(
        correctionFields(
          await runToolContract(searchVotesTool, {
            from_date: '2026-10-19',
            to_date: '2026-10-29',
          }),
        ),
      ).toStrictEqual(
        [
          ['129', true],
          ['128', true],
          ['127', false],
          ['126', true],
          ['125', true],
          ['120', true],
          ['119', true],
        ].map(([n, has_corrections]) => ({ id: `VTANR5L17V${n}`, has_corrections })),
      );
      expect(
        correctionFields(
          await runToolContract(searchVotesTool, {
            chamber: 'senat',
            from_date: '2025-02-01',
            to_date: '2025-02-11',
          }),
        ),
      ).toStrictEqual([
        { id: 'scr2024-11', has_corrections: true },
        { id: 'scr2024-10', has_corrections: false },
        { id: 'scr2024-7', has_corrections: true },
      ]);
    });
  });
});
