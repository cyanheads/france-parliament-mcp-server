/**
 * @fileoverview Exercise dossier selector contracts over a published SQLite generation.
 * @module tests/tools/dossier-filters
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { getDossierTool } from '../../src/mcp-server/tools/definitions/get-dossier.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchDossiersTool } from '../../src/mcp-server/tools/definitions/search-dossiers.tool.js';
import { editToolSnapshot, toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot(true, '2025-03-10T23:30:00Z');

beforeEach(() =>
  editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,procedure,state,last_date,origin,detail) VALUES
        ('fixture','v1','assemblee','DLR5L17N21','Forêt ordinaire','proposition_de_loi','in_progress','2025-03-01','assemblee','{"procedureParlementaire":{"code":"2"}}'),
        ('fixture','v1','assemblee','DLR5L17N22','Forêt référendaire','proposition_de_loi',NULL,'2025-03-02','assemblee','{"procedureParlementaire":{"code":{"#text":" 23 "}}}'),
        ('fixture','v1','assemblee','DLR5L17N23','Dossier sans état',NULL,NULL,'2025-03-03',NULL,'{"procedureParlementaire":{"code":72}}'),
        ('fixture','v1','assemblee','DLR5L17N24','Dossier adopté','organique','withdrawn','2025-03-04',NULL,NULL),
        ('fixture','v1','senat','ppl24-200','Restauration forêt','organique','withdrawn','2025-03-05','senat','{"typloicod":"pplo"}'),
        ('fixture','v1','senat','ppl24-201','Préservation forêt','organique','rejected','2025-03-06','senat','{"typloicod":"pplo"}'),
        ('fixture','v1','senat','ppl24-202','Forêt caduque','dape','lapsed','2025-03-07','senat','{"typloicod":"dape"}'),
        ('fixture','v1','senat','ppl24-203','Forêt fusionnée','dape','merged','2025-03-08','senat','{"typloicod":"dape"}'),
        ('fixture','v1','senat','ppl24-204','Projet retiré','projet_de_loi','withdrawn','2025-03-09','senat','{"typloicod":"pjl"}'),
        ('fixture','v1','senat','ppl24-205','Projet adopté','organique','adopted','2025-03-10','senat','{"typloicod":"pjlo"}'),
        ('fixture','v1','senat','ppl24-206','Forêt abandonnée','dape','lapsed','2025-02-28','senat','{"typloicod":"dape"}');
      INSERT INTO dossier_bridge VALUES
        ('DLR5L17N21','ppl24-200','senatChemin'),
        ('DLR5L17N22','ppl24-201','url_an'),
        ('DLR5L17N24','ppl24-205','senatChemin');
      INSERT INTO reference_values(source_id,revision,chamber,topic,code,label) VALUES
        ('fixture','v1','assemblee','procedures','2','Proposition de loi'),
        ('fixture','v1','assemblee','procedures','23','Proposition référendaire'),
        ('fixture','v1','assemblee','procedures','72','Type non normalisé'),
        ('fixture','v1','senat','procedures','typloi:pplo','Proposition de loi organique'),
        ('fixture','v1','senat','procedures','typloi:pjlo','Projet de loi organique'),
        ('fixture','v1','senat','procedures','typloi:cadr','Projet de loi-cadre'),
        ('fixture','v1','senat','procedures','typloi:dape','Demande d’attribution');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
    `);
  }),
);

async function search(input: Record<string, unknown>, expected: object) {
  const result = await runToolContract(searchDossiersTool, input);
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const text = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const body = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/.exec(text[0] ?? '')?.[2];
  expect(body, text[0]).toBeDefined();
  const enrichment = ['effective_limit', 'notices', 'selectors'];
  const structured = Object.fromEntries(
    Object.entries(result.structuredContent ?? {}).filter(([key]) => !enrichment.includes(key)),
  );
  expect(JSON.parse(body ?? '')).toEqual(structured);
  return text.join('\n');
}

const item = (id: string, fields: object = {}) => expect.objectContaining({ id, ...fields });

it('uses the pinned Paris date across bridged search, detail, and coverage', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,last_date,last_stage) VALUES
        ('fixture','v1','assemblee','DLR5L17N31','Calendrier exemplaire','2025-03-15','Assemblée programmée'),
        ('fixture','v1','senat','ppl24-301','Calendrier exemplaire','2025-03-14','Sénat programmé'),
        ('fixture','v1','senat','ppl24-302','Calendrier prochain','2025-03-19','Pas encore');
      INSERT INTO dossier_bridge VALUES ('DLR5L17N31','ppl24-301','senatChemin');
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,parent_id,ordinal,date,label) VALUES
        ('fixture','v1','assemblee','DLR5L17N31','ROOT',NULL,0,NULL,'Commission mixte'),
        ('fixture','v1','assemblee','DLR5L17N31','MID','ROOT',1,NULL,'Étape intermédiaire'),
        ('fixture','v1','assemblee','DLR5L17N31','OLD','MID',2,'2025-03-11','Dépôt'),
        ('fixture','v1','assemblee','DLR5L17N31','FUTURE',NULL,3,'2025-03-15','Assemblée programmée'),
        ('fixture','v1','senat','ppl24-301','OTHER',NULL,0,'2025-03-11','Rapport Sénat'),
        ('fixture','v1','senat','ppl24-301','NEXT',NULL,1,'2025-03-14','Sénat programmé'),
        ('fixture','v1','senat','ppl24-302','ONLY',NULL,0,'2025-03-19','Pas encore');
      INSERT INTO coverage SELECT chamber,'dossiers',NULL,min(last_date),max(last_date),count(*) FROM dossiers GROUP BY chamber;
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
    `);
  });
  const coverage = [
    expect.objectContaining({ chamber: 'assemblee', last_date: '2025-03-11', records: 6 }),
    expect.objectContaining({ chamber: 'senat', last_date: '2025-03-11', records: 10 }),
  ];
  await search(
    { query: 'calendrier', from_date: '2025-03-11', to_date: '2025-03-11', limit: 1 },
    {
      items: [
        item('DLR5L17N31', {
          last_date: '2025-03-11',
          last_stage: 'Commission mixte',
          next_date: '2025-03-14',
          next_stage: 'Sénat programmé',
        }),
      ],
      total: 1,
      next_offset: null,
      coverage,
    },
  );
  await search({ query: 'calendrier', from_date: '2025-03-12' }, { items: [], total: 0 });
  await search(
    { query: 'calendrier', limit: 1 },
    {
      total: 2,
      next_offset: 1,
      items: [item('DLR5L17N31')],
    },
  );
  await search(
    { query: 'calendrier', limit: 1, offset: 1 },
    {
      total: 2,
      next_offset: null,
      items: [item('ppl24-302', { last_date: null, last_stage: null, next_date: '2025-03-19' })],
    },
  );
  const detail = await runToolContract(getDossierTool, { id: 'DLR5L17N31' });
  expect(detail.structuredContent).toMatchObject({
    coverage,
    dossier: {
      dossiers: [
        item('DLR5L17N31', {
          last_date: '2025-03-11',
          last_stage: 'Commission mixte',
          next_date: '2025-03-15',
        }),
        item('ppl24-301', {
          last_date: '2025-03-11',
          last_stage: 'Rapport Sénat',
          next_date: '2025-03-14',
        }),
      ],
      timeline: expect.arrayContaining([
        expect.objectContaining({ event_id: 'NEXT', date: '2025-03-14' }),
        expect.objectContaining({ event_id: 'ROOT', date: null }),
      ]),
    },
  });
  const reference = await runToolContract(listReferenceTool, { topic: 'coverage' });
  expect(reference.structuredContent).toMatchObject({ items: expect.arrayContaining(coverage) });
  const empty = await runToolContract(getDossierTool, {
    id: 'ppl24-302',
    sections: ['votes', 'texts'],
  });
  expect(empty.structuredContent).toMatchObject({
    found: true,
    dossier: {
      id: 'ppl24-302',
      link_source: 'none',
      texts: [],
      votes: [],
      vote_total: 0,
      vote_continuation: null,
    },
  });
  expect(empty.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringContaining('"votes":[]'),
  });
});

it('preserves exact displayed procedures and state precedence for linked dossiers', async () => {
  await search(
    { procedure: 'proposition_de_loi' },
    {
      total: 2,
      items: [
        item('DLR5L17N22', { state: 'rejected' }),
        item('DLR5L17N21', { state: 'in_progress' }),
      ],
    },
  );
  await search(
    { procedure: 'organique' },
    {
      total: 1,
      items: [item('DLR5L17N24', { state: 'adopted' })],
    },
  );
  await search(
    { procedure: 'PJL', state: 'promulgated' },
    {
      total: 1,
      items: [item('DLR5L17N10', { state: 'promulgated' })],
    },
  );
  await search({ query: 'sans état' }, { total: 1, items: [item('DLR5L17N23', { state: null })] });
});

it('selects the exact Assemblée codes published by the procedure reference', async () => {
  const reference = await runToolContract(listReferenceTool, { topic: 'procedures' });
  expect(reference.structuredContent).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ code: '2' }),
      expect.objectContaining({ code: '23' }),
    ]),
  });
  await search(
    { procedure: '2' },
    {
      total: 1,
      items: [item('DLR5L17N21', { senat_id: 'ppl24-200', procedure: 'proposition_de_loi' })],
    },
  );
  await search({ procedure: '23' }, { total: 1, items: [item('DLR5L17N22')] });
  await search({ procedure: '72' }, { total: 1, items: [item('DLR5L17N23', { procedure: null })] });
});

it('matches a Sénat alias through the bridge and composes with filters and pages', async () => {
  await search(
    { procedure: 'typloi:pplo', limit: 1 },
    {
      total: 2,
      next_offset: 1,
      items: [item('DLR5L17N22', { procedure: 'proposition_de_loi' })],
    },
  );
  await search(
    { procedure: 'typloi:pplo', limit: 1, offset: 1 },
    {
      total: 2,
      next_offset: null,
      items: [item('DLR5L17N21')],
    },
  );
  expect(
    await search(
      { procedure: 'typloi:pplo', offset: 2 },
      {
        total: 2,
        next_offset: null,
        items: [],
      },
    ),
  ).toContain('The offset is past the last match.');
  expect(
    await search(
      {
        procedure: ' typloi:pplo ',
        query: 'restauration forêt',
        origin: 'assemblee',
        state: 'in_progress',
        from_date: '2025-03-05',
        to_date: '2025-03-05',
        limit: 101,
      },
      { total: 1, items: [item('DLR5L17N21')], effective_limit: 100 },
    ),
  ).toContain('Requested limit 101 was reduced to 100.');
  await search({ procedure: 'typloi:pjlo' }, { total: 1, items: [item('DLR5L17N24')] });
  await search({ procedure: 'typloi:dape', limit: 1 }, { total: 3, items: [item('ppl24-203')] });
});

it('distinguishes recognized empty selectors from unknown procedures', async () => {
  for (const input of [
    { procedure: 'typloi:cadr' },
    { procedure: 'loi_de_finances' },
    { procedure: '2', query: 'introuvable' },
  ]) {
    await search(input, { total: 0, next_offset: null, items: [] });
  }
  await search(
    { procedure: 'dape' },
    { total: 3, items: [item('ppl24-203'), item('ppl24-202'), item('ppl24-206')] },
  );

  const invalid = await runToolContract(searchDossiersTool, { procedure: 'typloi:unknown' });
  expect(invalid.isError).toBe(true);
  expect(invalid.structuredContent).toMatchObject({
    error: {
      data: {
        field: 'procedure',
        reason: 'invalid_selector',
        recovery: { hint: expect.stringContaining('topic procedures') },
      },
    },
  });
  expect(JSON.stringify(invalid.content)).toContain('topic procedures');
  expect(searchDossiersTool.errors).toContainEqual(
    expect.objectContaining({ reason: 'invalid_selector' }),
  );
});

it.each([
  ['rejected', 'DLR5L17N22'],
  ['withdrawn', 'ppl24-204'],
  ['lapsed', 'ppl24-202'],
  ['merged', 'ppl24-203'],
])('filters the resolved dossier state %s', async (state, id) => {
  await search(
    { state, from_date: '2025-03-01', limit: 1 },
    {
      total: 1,
      next_offset: null,
      items: [item(id, { state })],
    },
  );
});

it('excludes other resolved states and rejects an unsupported state', async () => {
  await search(
    { state: 'lapsed', procedure: 'typloi:dape', query: 'forêt', offset: 1, limit: 1 },
    { total: 2, next_offset: null, items: [item('ppl24-206', { state: 'lapsed' })] },
  );
  await search({ state: 'withdrawn', query: 'restauration forêt' }, { total: 0, items: [] });
  const invalidInput: Record<string, unknown> = { state: 'retiré' };
  const invalid = await runToolContract(searchDossiersTool, invalidInput);
  expect(invalid.isError).toBe(true);
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
  expect(JSON.stringify(invalid.content)).toContain('state: Invalid option');
});
