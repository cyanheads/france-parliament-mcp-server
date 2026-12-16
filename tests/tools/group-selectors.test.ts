/** @fileoverview Political group selectors and references over a published mirror. */
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { rebuildAmendmentGroupSpans } from '../../src/services/senat/amendment-groups.js';
import { editToolSnapshot, toolSnapshot, voteUrl } from '../helpers/tool-snapshot.js';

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

  it('coalesces Sénat group labels and resolves verified dated AMELI aliases with and without spans', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO organs(source_id,revision,chamber,id,kind,label) VALUES
          ('fixture','v1','senat','UC','group','Groupe Union Centriste et Indépendants'),
          ('fixture','v1','senat','UMP','group','Groupe Les Républicains');
        INSERT INTO memberships(source_id,revision,chamber,member_id,membership_id,kind,organ_id,label,start_date,end_date) VALUES
          ('fixture','v1','senat','04070G','m1','group','UC','Groupe Union Centriste et Indépendants','2024-10-01',NULL),
          ('fixture','v1','senat','07004J','m2','group','HIST','Groupe Union Centriste et Indépendants','2024-10-01','2024-12-31'),
          ('fixture','v1','senat','04045F','m3','group','LREM','Groupe Rassemblement des démocrates, progressistes et indépendants','2017-06-28',NULL),
          ('fixture','v1','senat','01058X','m4','group','UMP','Groupe Les Républicains','2002-12-11',NULL);
        INSERT INTO members(source_id,revision,chamber,id,name,status,group_code,group_name) VALUES
          ('fixture','v1','senat','04070G','Catherine Morin-Desailly','current','UC','Groupe Union Centriste et Indépendants'),
          ('fixture','v1','senat','07004J','Nathalie Goulet','current','UC','Groupe Union Centriste et Indépendants'),
          ('fixture','v1','senat','04045F','Patricia Schillinger','current','LREM','Groupe Rassemblement des démocrates, progressistes et indépendants'),
          ('fixture','v1','senat','01058X','Bruno Sido','current','UMP','Groupe Les Républicains');
        INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome) VALUES
          ('fixture','v1','senat','scr2025-169','169','2026-01-28','Aide à mourir','rejected'),
          ('fixture','v1','senat','scr2024-12','12','2024-12-01','Scrutin ambigu','adopted'),
          ('fixture','v1','senat','scr2024-13','13',NULL,'Scrutin sans date','adopted');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,label,majority,provenance,pour,contre,abstention,non_votant) VALUES
          ('fixture','v1','senat','scr2025-169','LREM','LREM',NULL,'contre','derived',0,1,0,0),
          ('fixture','v1','senat','scr2025-169','UC','UC',NULL,NULL,'derived',1,1,0,0),
          ('fixture','v1','senat','scr2025-169','UMP','UMP',NULL,'pour','derived',1,0,0,0),
          ('fixture','v1','senat','scr2025-169','unresolved',NULL,NULL,NULL,'derived',1,0,0,0),
          ('fixture','v1','senat','scr2024-12','UC','UC',NULL,'pour','derived',1,0,0,0),
          ('fixture','v1','senat','scr2024-13','UC','UC',NULL,'pour','derived',1,0,0,0);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_code) VALUES
          ('fixture','v1','senat','scr2025-169','04070G','pour','UC'),
          ('fixture','v1','senat','scr2025-169','07004J','contre','UC'),
          ('fixture','v1','senat','scr2025-169','04045F','contre','LREM'),
          ('fixture','v1','senat','scr2025-169','01058X','pour','UMP'),
          ('fixture','v1','senat','scr2025-169','99999X','pour',NULL),
          ('fixture','v1','senat','scr2024-12','04070G','pour','UC'),
          ('fixture','v1','senat','scr2024-13','04070G','pour','UC');
      `);
      rebuildAmendmentGroupSpans(db);
    });

    const checkAliases = async () => {
      const detail = await runToolContract(getVoteTool, { id: 'scr2025-169', positions_limit: 5 });
      expectResult(detail, {
        vote: {
          groups: [
            expect.objectContaining({
              group_code: 'LREM',
              label: 'Groupe Rassemblement des démocrates, progressistes et indépendants',
            }),
            expect.objectContaining({
              group_code: 'UC',
              label: 'Groupe Union Centriste et Indépendants',
            }),
            expect.objectContaining({ group_code: 'UMP', label: 'Groupe Les Républicains' }),
            expect.objectContaining({ group_key: 'unresolved', group_code: null, label: null }),
          ],
        },
      });

      expectResult(await runToolContract(getVoteTool, { id: 'scr2025-169', group: 'UCI' }), {
        vote: {
          positions: [
            expect.objectContaining({ member_id: '04070G', group_code: 'UC' }),
            expect.objectContaining({ member_id: '07004J', group_code: 'UC' }),
          ],
          positions_total: 2,
          next_offset: null,
        },
      });

      expectResult(await runToolContract(getVoteTool, { id: 'scr2025-169', against_group: true }), {
        vote: { positions: [], positions_total: 0, next_offset: null },
      });

      expectResult(await runToolContract(getVoteTool, { id: 'scr2025-169', group: 'LaREM' }), {
        vote: {
          positions: [expect.objectContaining({ member_id: '04045F', group_code: 'LREM' })],
          positions_total: 1,
          next_offset: null,
        },
      });

      const ambiguous = await runToolContract(getVoteTool, { id: 'scr2024-12', group: 'UCI' });
      expectResult(ambiguous, { vote: { positions: [], positions_total: 0, next_offset: null } });
      expect(text(ambiguous)).toContain('No named positions match these filters.');

      const undated = await runToolContract(getVoteTool, { id: 'scr2024-13', group: 'UCI' });
      expectResult(undated, { vote: { positions: [], positions_total: 0, next_offset: null } });
    };

    await checkAliases();
    await editToolSnapshot((db) => {
      db.exec('DROP TABLE amendment_group_spans;');
    });
    await checkAliases();
  });

  it('filters Assemblée PO0 anonymous-group positions by dated group code or organ label', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO organs(source_id,revision,chamber,id,kind,label,start_date,end_date,detail) VALUES
          ('fixture','v1','assemblee','PO845407','GP','Ensemble pour la République','2024-07-18',NULL,'{"libelleAbrev":"EPR"}'),
          ('fixture','v1','assemblee','PO700001','GP','Ancien intitulé EPR','2017-06-27','2022-06-21','{"libelleAbrev":"EPR"}'),
          ('fixture','v1','assemblee','PO845401','GP','Rassemblement National','2024-07-18',NULL,'{"libelleAbrev":"RN"}');
        INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V489','489','2024-12-02','Scrutin anonyme complet','rejected','ordinaire'),
          ('fixture','v1','assemblee','VTANR5L17V1302','1302','2025-04-07','Scrutin anonyme partiel','adopted','ordinaire');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,label,majority,provenance,pour,contre,abstention,non_votant) VALUES
          ('fixture','v1','assemblee','VTANR5L17V489','PO0:0',NULL,NULL,'contre','published',0,1,0,0),
          ('fixture','v1','assemblee','VTANR5L17V489','PO0:1',NULL,NULL,'contre','published',0,2,0,0),
          ('fixture','v1','assemblee','VTANR5L17V1302','PO0:0',NULL,NULL,'contre','published',0,1,0,0),
          ('fixture','v1','assemblee','VTANR5L17V1302','PO845407:1','EPR','Ensemble pour la République','pour','published',1,0,0,0);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_key,group_code,detail) VALUES
          ('fixture','v1','assemblee','VTANR5L17V489','PA267200','contre',NULL,'EPR','{"source_group_key":"PO0:1"}'),
          ('fixture','v1','assemblee','VTANR5L17V489','PA795000','contre',NULL,'EPR','{"source_group_key":"PO0:1"}'),
          ('fixture','v1','assemblee','VTANR5L17V489','PA266808','contre',NULL,'DR','{"source_group_key":"PO0:0"}'),
          ('fixture','v1','assemblee','VTANR5L17V1302','PA793000','contre',NULL,'RN','{"source_group_key":"PO0:0"}'),
          ('fixture','v1','assemblee','VTANR5L17V1302','PA267200','pour','PO845407:1','EPR','{"source_group_key":"PO845407:1"}');
      `);
    });

    expectResult(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V489',
        group: 'EPR',
        positions_limit: 1,
      }),
      {
        vote: {
          dossier_id: null,
          dossier_ids: [],
          groups: [
            expect.objectContaining({ group_key: 'PO0:0', group_code: null, label: null }),
            expect.objectContaining({ group_key: 'PO0:1', group_code: null, label: null }),
          ],
          positions: [expect.objectContaining({ member_id: 'PA267200', group_code: 'EPR' })],
          positions_total: 2,
          next_offset: 1,
        },
      },
    );

    expectResult(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V489',
        group: 'Ensemble pour la République',
        offset: 1,
        positions_limit: 1,
      }),
      {
        vote: {
          positions: [expect.objectContaining({ member_id: 'PA795000', group_code: 'EPR' })],
          positions_total: 2,
          next_offset: null,
        },
      },
    );

    expectResult(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V489',
        group: 'Ensemble pour la République',
        against_group: true,
      }),
      { vote: { positions: [], positions_total: 0, next_offset: null } },
    );

    expectResult(
      await runToolContract(getVoteTool, {
        id: 'VTANR5L17V489',
        group: 'Ancien intitulé EPR',
      }),
      { vote: { positions: [], positions_total: 0, next_offset: null } },
    );

    expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V1302', group: 'RN' }), {
      vote: {
        groups: expect.arrayContaining([
          expect.objectContaining({ group_key: 'PO0:0', group_code: null, label: null }),
        ]),
        positions: [expect.objectContaining({ member_id: 'PA793000', group_code: 'RN' })],
        positions_total: 1,
        next_offset: null,
      },
    });

    expectResult(
      await runToolContract(getVoteTool, { id: 'VTANR5L17V1302', group: 'Rassemblement National' }),
      {
        vote: {
          positions: [expect.objectContaining({ member_id: 'PA793000', group_code: 'RN' })],
          positions_total: 1,
          next_offset: null,
        },
      },
    );

    expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V489', group: 'unresolved' }), {
      vote: { positions: [], positions_total: 0, next_offset: null },
    });
  });

  it('keeps blank group selectors omitted and accepts alphanumeric tokens with punctuation on vote detail', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V600','600','2025-05-01','Scrutin LFI','adopted','ordinaire');
        INSERT INTO vote_groups(source_id,revision,chamber,vote_id,group_key,group_code,label,majority,provenance,pour,contre,abstention) VALUES
          ('fixture','v1','assemblee','VTANR5L17V600','PO845413:0','LFI-NFP','La France insoumise - Nouveau Front Populaire','pour','published',2,0,0);
        INSERT INTO vote_positions(source_id,revision,chamber,vote_id,member_id,position,group_key,group_code) VALUES
          ('fixture','v1','assemblee','VTANR5L17V600','PA10','pour','PO845413:0','LFI-NFP'),
          ('fixture','v1','assemblee','VTANR5L17V600','PA11','contre','PO20','ECO');
      `);
    });

    for (const group of ['', '   ']) {
      expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V600', group }), {
        found: true,
        vote: { positions_total: 2 },
      });
      expectResult(await runToolContract(getVoteTool, { id: 'scr2024-7', group }), {
        found: true,
        vote: { positions_total: 4 },
      });
    }

    expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V600', group: 'LFI-NFP' }), {
      found: true,
      vote: {
        positions: [expect.objectContaining({ member_id: 'PA10', group_code: 'LFI-NFP' })],
        positions_total: 1,
      },
    });

    expectResult(await runToolContract(getVoteTool, { id: 'VTANR5L17V600', group: '2A!' }), {
      found: true,
      vote: { positions: [], positions_total: 0 },
    });
  });

  it('rejects punctuation-only group selectors up front with a group-specific recovery hint', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type) VALUES
          ('fixture','v1','assemblee','VTANR5L17V601','601','2025-05-02','Scrutin vide','adopted','ordinaire');
      `);
    });

    for (const selector of [
      { id: 'VTANR5L17V25' },
      { id: 'scr2024-7' },
      { session: '2024', number: 7 },
      { id: 'VTANR5L17V999999' },
      { id: 'scr2024-999' },
      { id: 'VTANR5L17V601' },
    ]) {
      for (const group of ['--', '-', '.', '   ---   ']) {
        const result = await runToolContract(getVoteTool, { ...selector, group });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.ValidationError,
            data: {
              field: 'group',
              reason: 'invalid_selector',
              recovery: {
                hint: expect.stringContaining('group'),
              },
            },
          },
        });
        const rendered = text(result);
        expect(rendered).toContain('invalid_selector');
        expect(rendered).not.toContain('supply both Sénat session and number');
      }
    }
  });

  it('reports unresolved Sénat positions as not comparable under against_group', async () => {
    const result = await runToolContract(getVoteTool, {
      id: voteUrl,
      group: 'unresolved',
      against_group: true,
    });
    expectResult(result, {
      vote: {
        positions: [],
        positions_total: 0,
        next_offset: null,
        comparable_positions: 0,
        not_comparable_positions: 2,
      },
    });
    expect(result.structuredContent).toHaveProperty(
      'notices',
      expect.arrayContaining([
        expect.stringContaining('0 comparable'),
        'No named positions match these filters. To search all named positions, omit against_group, group and position.',
      ]),
    );
    expect(text(result)).toContain('0 comparable');
  });

  it('enriches warm Assemblée causePositionVote labels while keeping other vote codes intact', async () => {
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO reference_values(source_id,revision,chamber,topic,code,label,detail) VALUES
          ('fixture','v1','assemblee','vote_codes','MG','MG',NULL),
          ('fixture','v1','assemblee','vote_codes','MOC','motion de censure',NULL),
          ('fixture','v1','assemblee','vote_codes','PAN','PAN',NULL),
          ('fixture','v1','assemblee','vote_codes','PSE','PSE',NULL),
          ('fixture','v1','assemblee','vote_codes','SPO','scrutin public ordinaire',NULL),
          ('fixture','v1','assemblee','vote_codes','SPS','scrutin public solennel',NULL),
          ('fixture','v1','assemblee','vote_codes','AUTRE','AUTRE',NULL),
          ('fixture','v1','senat','vote_codes','posvot:1','pour','{"source_code":"1","source_table":"posvot"}'),
          ('fixture','v1','senat','vote_codes','stavot:8','Président de séance','{"source_code":"8","source_table":"stavot"}');
      `);
    });

    expectResult(await runToolContract(listReferenceTool, { topic: 'vote_codes' }), {
      topic: 'vote_codes',
      items: [
        { chamber: 'assemblee', code: 'AUTRE', label: 'AUTRE' },
        { chamber: 'assemblee', code: 'MG', label: 'Membre du gouvernement' },
        { chamber: 'assemblee', code: 'MOC', label: 'motion de censure' },
        { chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' },
        { chamber: 'assemblee', code: 'PSE', label: 'Président de séance' },
        { chamber: 'assemblee', code: 'SPO', label: 'scrutin public ordinaire' },
        { chamber: 'assemblee', code: 'SPS', label: 'scrutin public solennel' },
        {
          chamber: 'senat',
          code: 'posvot:1',
          label: 'pour',
          source_code: '1',
          source_table: 'posvot',
        },
        {
          chamber: 'senat',
          code: 'stavot:8',
          label: 'Président de séance',
          source_code: '8',
          source_table: 'stavot',
        },
      ],
    });

    // The same lookup as before the import: posvot:1 and PAN resolve, a bare Sénat number does not.
    expectResult(
      await runToolContract(listReferenceTool, {
        topic: 'vote_codes',
        codes: ['posvot:1', '1', 'PAN'],
      }),
      {
        items: [
          { chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' },
          {
            chamber: 'senat',
            code: 'posvot:1',
            label: 'pour',
            source_code: '1',
            source_table: 'posvot',
          },
        ],
        unknown_codes: ['1'],
      },
    );
  });
});

describe('cold group data', () => {
  toolSnapshot(false);

  it('reports initialization guidance for groups and votes and returns baseline vote codes', async () => {
    const groups = await runToolContract(listReferenceTool, { topic: 'groups' });
    expectResult(groups, { topic: 'groups', items: [] });
    expect(groups.structuredContent).toHaveProperty(
      'notice',
      expect.stringContaining('mirror:init'),
    );
    expect(text(groups)).toContain('mirror:init');

    const voteCodes = await runToolContract(listReferenceTool, { topic: 'vote_codes' });
    expectResult(voteCodes, {
      topic: 'vote_codes',
      items: expect.arrayContaining([
        { chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' },
        { chamber: 'assemblee', code: 'MG', label: 'Membre du gouvernement' },
        { chamber: 'assemblee', code: 'PSE', label: 'Président de séance' },
        { chamber: 'assemblee', code: 'SPO', label: 'scrutin public ordinaire' },
        {
          chamber: 'senat',
          code: 'posvot:1',
          label: 'pour',
          source_code: '1',
          source_table: 'posvot',
        },
      ]),
    });
    expect(text(voteCodes)).toContain('mirror:init');

    const vote = await runToolContract(getVoteTool, { id: voteUrl, group: 'unresolved' });
    expect(vote.isError).toBe(true);
    expect(vote.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { reason: 'mirror_not_ready' } },
    });
    expect(text(vote)).toContain('mirror:init');
  });
});
