/** @fileoverview Member voting records and against-group filtering over a published mirror. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

function checkPage(result: Awaited<ReturnType<typeof runToolContract>>, expected: object) {
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const body = result.content[0];
  if (body?.type !== 'text') throw new Error('Expected a text block.');
  const match = /^```json\n([^\n]+)\n```/.exec(body.text);
  if (!match?.[1]) throw new Error('Expected a fenced JSON object.');
  expect(JSON.parse(match[1])).toMatchObject(expected);
}

function checkNotice(result: Awaited<ReturnType<typeof runToolContract>>, message: string) {
  expect(result.structuredContent).toHaveProperty('notices', expect.arrayContaining([message]));
  expect(JSON.stringify(result.content)).toContain(message);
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
});
