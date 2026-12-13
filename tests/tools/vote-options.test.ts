/** @fileoverview Named dissent filtering and vote group summaries over a published snapshot. */
import { z } from '@cyanheads/mcp-ts-core';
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
    const emptyData = read(empty);
    expect(emptyData.vote).toMatchObject({
      positions: [],
      positions_total: 0,
      next_offset: null,
      comparable_positions: 1,
      not_comparable_positions: 0,
    });
    expect(emptyData.notices.some((notice: string) => notice.includes('comparable'))).toBe(false);
    const recovery = 'To search all named positions, omit against_group, group and position.';
    expect(JSON.stringify(empty.content)).toContain(recovery);
    const unknown = await runToolContract(getVoteTool, { ...input, group: 'UNKNOWN' });
    const unknownData = read(unknown);
    expect(unknownData.vote).toMatchObject({
      positions_total: 0,
      comparable_positions: 0,
      not_comparable_positions: 0,
    });
    expect(unknownData.notices).toContain(`No named positions match these filters. ${recovery}`);
    expect(unknownData.notices.some((notice: string) => notice.includes('comparable'))).toBe(false);
    expect(JSON.stringify(unknown.content)).toContain(recovery);
    const ordinary = read(await runToolContract(getVoteTool, { ...input, against_group: false }));
    expect(ordinary.vote.positions_total).toBe(20);
    expect(ordinary.vote).not.toHaveProperty('comparable_positions');
    expect(ordinary.vote).not.toHaveProperty('not_comparable_positions');

    const missing = read(
      await runToolContract(getVoteTool, { id: 'VTANR5L17V999999', against_group: true }),
    );
    expect(missing).toMatchObject({ found: false, vote: null });
    expect(missing).not.toHaveProperty('comparable_positions');
    expect(missing).not.toHaveProperty('not_comparable_positions');
  });

  it('reports dissent evaluability on all-PO0, mixed tied Assemblée, and mixed tied Sénat votes', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V489','489','2024-12-02','Scrutin PO0','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V5579','5579','2026-02-19','Scrutin mixte AN','adopted','ordinaire'),
          ('fixture','v1','senat','scr2006-106','106','2007-02-15','Scrutin mixte Sénat','adopted',NULL);
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,label,majority,provenance,pour,contre,abstention,non_votant) VALUES
          ('fixture','v1','assemblee','VTANR5L17V489','PO0:0',NULL,NULL,'contre','published',0,4,0,0),
          ('fixture','v1','assemblee','VTANR5L17V5579','PO845407:0','EPR','Ensemble pour la République','pour','published',2,1,0,0),
          ('fixture','v1','assemblee','VTANR5L17V5579','PO845485:1','LIOT','Libertés, Indépendants, Outre-mer et Territoires','contre','published',0,1,1,0),
          ('fixture','v1','assemblee','VTANR5L17V5579','PO840056:2','NI','Non inscrit','pour','published',1,0,0,0),
          ('fixture','v1','senat','scr2006-106','UMP','UMP','Groupe UMP','pour','derived',2,1,0,0),
          ('fixture','v1','senat','scr2006-106','RDSE','RDSE','Groupe RDSE',NULL,'derived',0,1,1,0),
          ('fixture','v1','senat','scr2006-106','NI','NI','Non inscrits','pour','derived',1,0,0,0),
          ('fixture','v1','senat','scr2006-106','unresolved',NULL,NULL,NULL,'derived',1,0,0,0);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_key,group_code,cause,status,detail) VALUES
          -- All-PO0 Assemblée: 2 dated EPR, 1 null group_code (all not comparable), 1 dated NI (excluded), 1 PAN non-vote (excluded)
          ('fixture','v1','assemblee','VTANR5L17V489','PA1','contre',NULL,'EPR',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V489','PA2','pour',NULL,'EPR',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V489','PA3','contre',NULL,NULL,NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V489','PA4','contre',NULL,'NI',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V489','PA5','non_votant',NULL,'EPR','PAN',NULL,NULL),
          -- Mixed tied Assemblée: 3 EPR comparable (1 dissent PA12), 2 LIOT tied (not comparable), 1 NI (excluded), 1 PSE non-vote (excluded)
          ('fixture','v1','assemblee','VTANR5L17V5579','PA10','pour','PO845407:0','EPR',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA11','pour','PO845407:0','EPR',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA12','contre','PO845407:0','EPR',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA13','contre','PO845485:1','LIOT',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA14','abstention','PO845485:1','LIOT',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA15','contre','PO840056:2','NI',NULL,NULL,NULL),
          ('fixture','v1','assemblee','VTANR5L17V5579','PA16','non_votant','PO845407:0','EPR','PSE',NULL,NULL),
          -- Mixed tied Sénat: 3 UMP comparable (1 dissent 00003C), 2 RDSE tied, 1 unresolved group, 1 NULL position (4 not comparable),
          -- 1 NI (excluded), 1 sitting president status_code 8 (excluded), 1 serving Sénat president 77058M on 2007-02-15 (excluded)
          ('fixture','v1','senat','scr2006-106','00001A','pour',NULL,'UMP',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00002B','pour',NULL,'UMP',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00003C','contre',NULL,'UMP',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00004D','contre',NULL,'RDSE',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00005E','abstention',NULL,'RDSE',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00006F','pour',NULL,NULL,NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00007G',NULL,NULL,'UMP',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','00008H','contre',NULL,'NI',NULL,'Sans statut','{"status_code":"0"}'),
          ('fixture','v1','senat','scr2006-106','92005M','non_votant',NULL,'UMP',NULL,'Président de séance','{"status_code":"8"}'),
          ('fixture','v1','senat','scr2006-106','77058M','non_votant',NULL,'UMP',NULL,'Sans statut','{"status_code":"0"}');
      `);
    });

    // 1. All-PO0 Assemblée vote
    const allPo0 = await runToolContract(getVoteTool, {
      id: 'VTANR5L17V489',
      against_group: true,
      positions_limit: 5,
    });
    const allPo0Data = read(allPo0);
    expect(allPo0Data.vote).toMatchObject({
      positions: [],
      positions_total: 0,
      next_offset: null,
      comparable_positions: 0,
      not_comparable_positions: 3,
    });
    expect(allPo0Data.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('0 comparable'),
        'No named positions match these filters. To search all named positions, omit against_group, group and position.',
      ]),
    );
    expect(JSON.stringify(allPo0.content)).toContain('0 comparable');

    // 2. Mixed tied Assemblée vote across pages including offset past end
    for (const offset of [0, 1]) {
      const mixedAn = await runToolContract(getVoteTool, {
        id: 'VTANR5L17V5579',
        against_group: true,
        positions_limit: 1,
        offset,
      });
      const mixedAnData = read(mixedAn);
      expect(mixedAnData.vote).toMatchObject({
        positions_total: 1,
        comparable_positions: 3,
        not_comparable_positions: 2,
      });
      expect(mixedAnData.notices).toEqual(
        expect.arrayContaining([expect.stringContaining('3 comparable positions; 2 eligible')]),
      );
      expect(JSON.stringify(mixedAn.content)).toContain('3 comparable positions; 2 eligible');
    }

    // Filtered to a comparable-only group -> no evaluability notice
    const eprOnly = read(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V5579',
        group: 'EPR',
        against_group: true,
      }),
    );
    expect(eprOnly.vote).toMatchObject({
      positions_total: 1,
      comparable_positions: 3,
      not_comparable_positions: 0,
    });
    expect(eprOnly.notices).toEqual([]);

    // Position filter scoping + singular grammar branches
    const contreMixed = read(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V5579',
        position: 'contre',
        against_group: true,
      }),
    );
    expect(contreMixed.vote).toMatchObject({
      positions_total: 1,
      comparable_positions: 1,
      not_comparable_positions: 1,
    });
    expect(contreMixed.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('1 comparable position; 1 eligible position could not be compared'),
      ]),
    );

    const abstentionMixed = read(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V5579',
        position: 'abstention',
        against_group: true,
      }),
    );
    expect(abstentionMixed.vote).toMatchObject({
      positions_total: 0,
      comparable_positions: 0,
      not_comparable_positions: 1,
    });
    expect(abstentionMixed.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('0 comparable positions; 1 eligible position lacks'),
      ]),
    );

    // 3. Mixed tied Sénat vote: unfiltered, tied RDSE group, and NI-only slice
    const mixedSn = await runToolContract(getVoteTool, {
      id: 'scr2006-106',
      against_group: true,
    });
    const mixedSnData = read(mixedSn);
    expect(mixedSnData.vote).toMatchObject({
      positions_total: 1,
      comparable_positions: 3,
      not_comparable_positions: 4,
    });
    expect(mixedSnData.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('3 comparable positions; 4 eligible')]),
    );
    expect(JSON.stringify(mixedSn.content)).toContain('3 comparable positions; 4 eligible');

    const rdseOnly = await runToolContract(getVoteTool, {
      id: 'scr2006-106',
      group: 'RDSE',
      against_group: true,
    });
    const rdseData = read(rdseOnly);
    expect(rdseData.vote).toMatchObject({
      positions: [],
      positions_total: 0,
      comparable_positions: 0,
      not_comparable_positions: 2,
    });
    expect(rdseData.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('0 comparable')]),
    );
    expect(JSON.stringify(rdseOnly.content)).toContain('0 comparable');

    const niOnly = read(
      await runToolContract(getVoteTool, {
        id: 'scr2006-106',
        group: 'NI',
        against_group: true,
      }),
    );
    expect(niOnly.vote).toMatchObject({
      positions: [],
      positions_total: 0,
      comparable_positions: 0,
      not_comparable_positions: 0,
    });
    expect(niOnly.notices.some((notice: string) => notice.includes('comparable'))).toBe(false);
  });

  it('documents accepted dossier forms on frparl_search_votes dossier_id without adding JSON schema patterns', () => {
    const description = searchVotesTool.input.shape.dossier_id.description ?? '';
    expect(description).toContain('DLR');
    expect(description).toContain('signet');
    expect(description).toContain('URL');
    expect(description).toContain('not');
    const schema = z.toJSONSchema(searchVotesTool.input, { io: 'input' }) as {
      properties?: Record<string, Record<string, unknown>>;
    };
    const dossierProp = schema.properties?.dossier_id;
    expect(dossierProp).toBeDefined();
    expect(dossierProp).not.toHaveProperty('pattern');
    expect(dossierProp).not.toHaveProperty('minLength');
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
