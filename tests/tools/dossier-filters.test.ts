/**
 * @fileoverview Exercise dossier selector contracts over a published SQLite generation.
 * @module tests/tools/dossier-filters
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { getDossierTool } from '../../src/mcp-server/tools/definitions/get-dossier.tool.js';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchDossiersTool } from '../../src/mcp-server/tools/definitions/search-dossiers.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { normalizeAssembleeDossier } from '../../src/services/assemblee/normalize-assemblee-dossier.js';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import { insertBatch } from '../../src/services/parliament/schema.js';
import type { SourceRow } from '../../src/services/parliament/source-contract.js';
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

function parseFencedJson(result: Awaited<ReturnType<typeof runToolContract>>): {
  body: unknown;
  text: string;
} {
  const blocks = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
  const body = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/.exec(blocks[0] ?? '')?.[2];
  expect(body, blocks[0]).toBeDefined();
  return { body: JSON.parse(body ?? ''), text: blocks.join('\n') };
}

async function search(input: Record<string, unknown>, expected: object) {
  const result = await runToolContract(searchDossiersTool, input);
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const { body, text } = parseFencedJson(result);
  const enrichment = ['effective_limit', 'notices', 'selectors'];
  const structured = Object.fromEntries(
    Object.entries(result.structuredContent ?? {}).filter(([key]) => !enrichment.includes(key)),
  );
  expect(body).toEqual(structured);
  return text;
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

async function normalizeState(uid: string, actesLegislatifs: unknown[]) {
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const references = new Map<string, SourceRow<'reference_values'>>();
    const batches = normalizeAssembleeDossier(
      {
        uid,
        legislature: '17',
        titreDossier: { titre: `Dossier ${uid}`, titreChemin: uid.toLowerCase() },
        procedureParlementaire: { code: '1', libelle: 'Projet de loi ordinaire' },
        actesLegislatifs: { acteLegislatif: actesLegislatifs },
      },
      {
        sourceId: 'an-dossiers',
        revision: 'fixture',
        path: 'fixture.zip',
        db,
        signal: new AbortController().signal,
        skip() {},
      },
      references,
    );
    const row = batches.find((b) => b.table === 'dossiers')?.rows[0];
    return { batches, state: row && 'state' in row ? row.state : undefined };
  } finally {
    db.close();
  }
}

it('characterizes definitive Assemblée rejections, direct dossier texts, and baseline state precedence', async () => {
  const nestedRejection = (famCode: string) => [
    {
      uid: 'L17-AN1-1',
      codeActe: 'AN1',
      '@xsi:type': 'Etape_Type',
      libelleActe: { nomCanonique: '1ère lecture (1ère assemblée saisie)' },
      actesLegislatifs: {
        acteLegislatif: [
          {
            uid: 'L17-DEPOT-1',
            codeActe: 'AN1-DEPOT',
            '@xsi:type': 'DepotInitiative_Type',
            dateActe: '2025-04-16',
          },
          {
            uid: 'L17-AN1-DEBATS-1',
            codeActe: 'AN1-DEBATS',
            '@xsi:type': 'Etape_Type',
            actesLegislatifs: {
              acteLegislatif: {
                uid: 'L17-DEC-1',
                codeActe: 'AN1-DEBATS-DEC',
                '@xsi:type': 'Decision_Type',
                dateActe: '2025-06-10',
                statutConclusion: { fam_code: famCode },
              },
            },
          },
        ],
      },
    },
  ];
  expect((await normalizeState('DLR5L17N90001', nestedRejection('TSORTF07'))).state).toBe(
    'rejected',
  );
  expect((await normalizeState('DLR5L17N90002', nestedRejection('TSORTF24'))).state).toBe(
    'rejected',
  );
  expect((await normalizeState('DLR5L17N90003', nestedRejection('TSORTF01'))).state).toBe(
    'in_progress',
  );

  const directTexts = await runToolContract(getDossierTool, {
    id: 'DLR5L17N10',
    sections: ['texts'],
  });
  expect(directTexts.isError).toBeFalsy();
  expect(directTexts.structuredContent).toMatchObject({
    found: true,
    dossier: {
      id: 'DLR5L17N10',
      texts: [expect.objectContaining({ id: 'PRJLANR5L17B0100', dossier_id: 'DLR5L17N10' })],
    },
  });
  const textBlock = directTexts.content.find((b) => b.type === 'text');
  expect(textBlock?.type === 'text' ? textBlock.text : '').toContain('PRJLANR5L17B0100');

  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,state,last_date) VALUES
        ('fixture','v1','assemblee','DLR5L17N40','Baseline AN progress SN rejected','in_progress','2025-03-01'),
        ('fixture','v1','senat','ppl24-400','Baseline AN progress SN rejected','rejected','2025-03-01'),
        ('fixture','v1','assemblee','DLR5L17N41','Baseline AN rejected SN null','rejected','2025-03-01'),
        ('fixture','v1','senat','ppl24-401','Baseline AN rejected SN null',NULL,'2025-03-01'),
        ('fixture','v1','assemblee','DLR5L17N42','Baseline both rejected','rejected','2025-03-01'),
        ('fixture','v1','senat','ppl24-402','Baseline both rejected','rejected','2025-03-01');
      INSERT INTO dossier_bridge VALUES
        ('DLR5L17N40','ppl24-400','senatChemin'),
        ('DLR5L17N41','ppl24-401','senatChemin'),
        ('DLR5L17N42','ppl24-402','senatChemin');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
    `);
  });
  await search(
    { query: 'baseline' },
    {
      total: 3,
      items: [
        item('DLR5L17N40', { state: 'in_progress' }),
        item('DLR5L17N41', { state: 'rejected' }),
        item('DLR5L17N42', { state: 'rejected' }),
      ],
    },
  );
});

it('clears Assemblée rejection on navette or CMP continuation in act order and re-marks later rejections', async () => {
  const reading = (id: string, code: string, label: string, children: unknown[]) => ({
    uid: id,
    codeActe: code,
    '@xsi:type': 'Etape_Type',
    libelleActe: { nomCanonique: label },
    actesLegislatifs: { acteLegislatif: children },
  });
  const depot = (id: string, code: string, dateActe: string) => ({
    uid: id,
    codeActe: code,
    '@xsi:type': 'DepotInitiative_Type',
    dateActe,
  });
  const decision = (id: string, code: string, dateActe: string, famCode: string) => ({
    uid: `${id}-DEBATS`,
    codeActe: code.replace(/-DEC$/, ''),
    '@xsi:type': 'Etape_Type',
    actesLegislatifs: {
      acteLegislatif: {
        uid: id,
        codeActe: code,
        '@xsi:type': 'Decision_Type',
        dateActe,
        statutConclusion: { fam_code: famCode },
      },
    },
  });
  const navette = (id: string, code: string, dateActe?: string) => ({
    uid: id,
    codeActe: code,
    '@xsi:type': 'DepotInitiativeNavette_Type',
    ...(dateActe ? { dateActe } : {}),
  });
  const renvoiCmp = (id: string, code: string, dateActe?: string) => ({
    uid: id,
    codeActe: code,
    '@xsi:type': 'RenvoiCMP_Type',
    ...(dateActe ? { dateActe } : {}),
  });

  // Later-dated navette continuation after SN1 TSORTF07 (DLR5L17N54218 shape)
  const navetteLater = await normalizeState('DLR5L17N54218', [
    reading('L17-AN1-54218', 'AN1', '1ère lecture (1ère assemblée saisie)', [
      depot('L17-DI-1', 'AN1-DEPOT', '2026-04-27'),
      decision('L17-DEC-1', 'AN1-DEBATS-DEC', '2026-06-23', 'TSORTF01'),
    ]),
    reading('L17-SN1-54218', 'SN1', '1ère lecture (2ème assemblée saisie)', [
      navette('L17-DIN-1', 'SN1-DEPOT', '2026-06-24'),
      decision('L17-DEC-2', 'SN1-DEBATS-DEC', '2026-10-26', 'TSORTF07'),
    ]),
    reading('L17-AN2-54218', 'AN2', 'deuxième lecture', [
      navette('L17-DIN-2', 'AN2-DEPOT', '2026-10-28'),
    ]),
  ]);
  expect(navetteLater.state).toBe('in_progress');

  // Same-date navette continuation (DLR5L17N53304 shape)
  expect(
    (
      await normalizeState('DLR5L17N53304', [
        reading('L17-SN1-1', 'SN1', '1ère lecture', [depot('L17-DI-2', 'SN1-DEPOT', '2025-12-03')]),
        reading('L17-AN1-1', 'AN1', '1ère lecture', [
          navette('L17-DIN-3', 'AN1-DEPOT', '2026-01-30'),
          decision('L17-DEC-3', 'AN1-DEBATS-DEC', '2026-06-11', 'TSORTF07'),
        ]),
        reading('L17-SN2-1', 'SN2', 'deuxième lecture', [
          navette('L17-DIN-4', 'SN2-DEPOT', '2026-06-11'),
        ]),
      ])
    ).state,
  ).toBe('in_progress');

  // Earlier-dated and undated continuations after TSORTF24
  expect(
    (
      await normalizeState('DLR5L17N91001', [
        reading('L17-AN1-2', 'AN1', '1ère lecture', [
          depot('L17-DI-3', 'AN1-DEPOT', '2025-05-01'),
          decision('L17-DEC-4', 'AN1-DEBATS-DEC', '2025-06-11', 'TSORTF24'),
        ]),
        reading('L17-SN1-2', 'SN1', '1ère lecture', [
          navette('L17-DIN-5', 'SN1-DEPOT', '2025-06-10'),
        ]),
      ])
    ).state,
  ).toBe('in_progress');
  expect(
    (
      await normalizeState('DLR5L17N91002', [
        reading('L17-AN1-3', 'AN1', '1ère lecture', [
          depot('L17-DI-4', 'AN1-DEPOT', '2025-05-01'),
          decision('L17-DEC-5', 'AN1-DEBATS-DEC', '2025-06-11', 'TSORTF07'),
        ]),
        reading('L17-SN1-3', 'SN1', '1ère lecture', [navette('L17-DIN-6', 'SN1-DEPOT')]),
      ])
    ).state,
  ).toBe('in_progress');

  // CMP-SAISIE (RenvoiCMP_Type) without CMP-DEPOT
  expect(
    (
      await normalizeState('DLR5L17N51702', [
        reading('L17-AN1-4', 'AN1', '1ère lecture', [
          depot('L17-DI-5', 'AN1-DEPOT', '2025-03-18'),
          decision('L17-DEC-6', 'AN1-DEBATS-DEC', '2025-06-02', 'TSORTF07'),
        ]),
        reading('L17-CMP-1', 'CMP', 'Commission Mixte Paritaire', [
          renvoiCmp('L17-CMPS-1', 'CMP-SAISIE', '2025-06-10'),
        ]),
      ])
    ).state,
  ).toBe('in_progress');

  // Rejection -> navette -> subsequent rejection stays rejected (DLR5L17N51919 shape)
  expect(
    (
      await normalizeState('DLR5L17N51919', [
        reading('L17-AN1-5', 'AN1', '1ère lecture', [
          depot('L17-DI-6', 'AN1-DEPOT', '2025-04-16'),
          decision('L17-DEC-7', 'AN1-DEBATS-DEC', '2025-06-10', 'TSORTF07'),
        ]),
        reading('L17-SN1-5', 'SN1', '1ère lecture', [
          navette('L17-DIN-7', 'SN1-DEPOT', '2025-06-10'),
          decision('L17-DEC-8', 'SN1-DEBATS-DEC', '2025-06-23', 'TSORTF07'),
        ]),
      ])
    ).state,
  ).toBe('rejected');

  // Rejection -> CMP -> subsequent rejecting Decision_Type with an earlier date still marks rejected
  expect(
    (
      await normalizeState('DLR5L17N91003', [
        reading('L17-AN1-6', 'AN1', '1ère lecture', [
          depot('L17-DI-7', 'AN1-DEPOT', '2025-04-16'),
          decision('L17-DEC-9', 'AN1-DEBATS-DEC', '2025-06-10', 'TSORTF07'),
        ]),
        reading('L17-CMP-2', 'CMP', 'Commission Mixte Paritaire', [
          renvoiCmp('L17-CMPS-2', 'CMP-SAISIE', '2025-06-10'),
          decision('L17-DEC-10', 'CMP-DEBATS-AN-DEC', '2025-06-09', 'TSORTF24'),
        ]),
      ])
    ).state,
  ).toBe('rejected');

  // Persist the normalized navette dossier into SQLite and confirm search + detail see in_progress
  await editToolSnapshot((db) => {
    for (const b of navetteLater.batches) insertBatch(db, b);
    db.exec(`INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');`);
  });
  await search(
    { query: 'DLR5L17N54218', state: 'in_progress' },
    { total: 1, items: [item('DLR5L17N54218', { state: 'in_progress' })] },
  );
  await search({ query: 'DLR5L17N54218', state: 'rejected' }, { total: 0, items: [] });
});

it('resolves bridged Assemblée rejected with Sénat in_progress as in_progress in search', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,state,last_date) VALUES
        ('fixture','v1','assemblee','DLR5L17N50','Navette active AN rejet SN cours','rejected','2025-03-04'),
        ('fixture','v1','senat','pjl24-500','Navette active AN rejet SN cours','in_progress','2025-03-05'),
        ('fixture','v1','assemblee','DLR5L17N51','Navette active AN cours SN rejet','in_progress','2025-03-04'),
        ('fixture','v1','senat','pjl24-501','Navette active AN cours SN rejet','rejected','2025-03-05'),
        ('fixture','v1','assemblee','DLR5L17N52','Navette rejet AN null SN rejet',NULL,'2025-03-04'),
        ('fixture','v1','senat','pjl24-502','Navette rejet AN null SN rejet','rejected','2025-03-05'),
        ('fixture','v1','assemblee','DLR5L17N53','Navette rejet AN rejet SN null','rejected','2025-03-04'),
        ('fixture','v1','senat','pjl24-503','Navette rejet AN rejet SN null',NULL,'2025-03-05'),
        ('fixture','v1','assemblee','DLR5L17N54','Navette rejet double','rejected','2025-03-04'),
        ('fixture','v1','senat','pjl24-504','Navette rejet double','rejected','2025-03-05');
      INSERT INTO dossier_bridge VALUES
        ('DLR5L17N50','pjl24-500','senatChemin'),
        ('DLR5L17N51','pjl24-501','senatChemin'),
        ('DLR5L17N52','pjl24-502','senatChemin'),
        ('DLR5L17N53','pjl24-503','senatChemin'),
        ('DLR5L17N54','pjl24-504','senatChemin');
      INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
    `);
  });

  await search(
    { query: 'navette', state: 'in_progress' },
    {
      total: 2,
      next_offset: null,
      items: [
        item('DLR5L17N50', { senat_id: 'pjl24-500', state: 'in_progress' }),
        item('DLR5L17N51', { senat_id: 'pjl24-501', state: 'in_progress' }),
      ],
    },
  );
  await search(
    { query: 'navette', state: 'rejected' },
    {
      total: 3,
      next_offset: null,
      items: [
        item('DLR5L17N52', { senat_id: 'pjl24-502', state: 'rejected' }),
        item('DLR5L17N53', { senat_id: 'pjl24-503', state: 'rejected' }),
        item('DLR5L17N54', { senat_id: 'pjl24-504', state: 'rejected' }),
      ],
    },
  );
  expect(
    await search(
      { query: 'navette', state: 'in_progress', offset: 2 },
      { total: 2, next_offset: null, items: [] },
    ),
  ).toContain('The offset is past the last match.');
});

it('includes Sénat reports and cross-dossier event_texts in getDossier texts without duplicates', async () => {
  const rapUrl = 'https://www.senat.fr/rap/l24-116/l24-116.html';
  const declUrl = 'https://www.assemblee-nationale.fr/dyn/opendata/DECLANR5L17B2247-N0.html';
  const mionUrl = 'https://www.assemblee-nationale.fr/dyn/opendata/MIONANR5L17B2247-N16.html';

  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,state,last_date) VALUES
        ('fixture','v1','assemblee','DLR5L17N60','Loi de finances test','in_progress','2025-03-08'),
        ('fixture','v1','senat','pjl24-600','Loi de finances test','in_progress','2025-03-08'),
        ('fixture','v1','assemblee','DLR5L17N61','Motion 49.3 soeur','in_progress','2025-03-08'),
        ('fixture','v1','assemblee','DLR5L17N62','Dossier liens orphelins','in_progress','2025-03-08');
      INSERT INTO dossier_bridge VALUES ('DLR5L17N60','pjl24-600','senatChemin');
      INSERT INTO texts(source_id,revision,chamber,id,dossier_id,public_id,number,date,title,official_url) VALUES
        ('fixture','v1','assemblee','PRJLANR5L17B0600','DLR5L17N60','PRJLANR5L17B0600','600','2025-03-01','Projet initial',NULL),
        ('fixture','v1','senat','senat:2024:600','pjl24-600','senat:2024:600','600','2025-03-03','Texte Sénat',NULL),
        ('fixture','v1','senat','dosleg:rap:116780',NULL,NULL,'116','2025-03-04','Rapport commission Sénat','${rapUrl}'),
        ('fixture','v1','assemblee','DECLANR5L17B2247-N0','DLR5L17N61','DECLANR5L17B2247-N0',NULL,'2025-03-05','Engagement 49.3','${declUrl}'),
        ('fixture','v1','assemblee','MIONANR5L17B2247-N16','DLR5L17N61','MIONANR5L17B2247-N16',NULL,'2025-03-05','Motion de censure 49.3','${mionUrl}'),
        ('fixture','v1','senat','dosleg:rap:undated',NULL,NULL,'99',NULL,'Rapport sans date',NULL),
        ('fixture','v1','senat','DECLANR5L17B2247-N0','pjl24-999',NULL,NULL,'2025-03-05','Faux homonyme autre chambre',NULL);
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,ordinal,date,label) VALUES
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-1',0,'2025-03-01','Dépôt'),
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-2',1,'2025-03-05','49.3'),
        ('fixture','v1','senat','pjl24-600','EV-SN-1',0,'2025-03-03','Lecture Sénat'),
        ('fixture','v1','senat','pjl24-600','EV-SN-2',1,'2025-03-04','Rapport Sénat'),
        ('fixture','v1','assemblee','DLR5L17N62','EV-ORPHAN',0,'2025-03-08','Lien manquant');
      INSERT INTO dossier_event_texts(source_id,revision,chamber,dossier_id,event_id,text_id,role) VALUES
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-1','PRJLANR5L17B0600','texte_associe'),
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-2','PRJLANR5L17B0600','texte_adopte'),
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-2','DECLANR5L17B2247-N0','texte_associe'),
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-2','MIONANR5L17B2247-N16','texte_associe'),
        ('fixture','v1','assemblee','DLR5L17N60','EV-AN-2','MISSING-TEXT','texte_associe'),
        ('fixture','v1','senat','pjl24-600','EV-SN-1','senat:2024:600','texte'),
        ('fixture','v1','senat','pjl24-600','EV-SN-1','dosleg:rap:116780','rapport'),
        ('fixture','v1','senat','pjl24-600','EV-SN-2','dosleg:rap:116780','rapport'),
        ('fixture','v1','senat','pjl24-600','EV-SN-2','dosleg:rap:undated','rapport'),
        ('fixture','v1','assemblee','DLR5L17N62','EV-ORPHAN','DOES-NOT-EXIST','texte_associe');
    `);
  });

  const expectedTexts = [
    expect.objectContaining({
      id: 'dosleg:rap:undated',
      chamber: 'senat',
      dossier_id: null,
      date: null,
    }),
    expect.objectContaining({
      id: 'PRJLANR5L17B0600',
      chamber: 'assemblee',
      dossier_id: 'DLR5L17N60',
      date: '2025-03-01',
    }),
    expect.objectContaining({
      id: 'senat:2024:600',
      chamber: 'senat',
      dossier_id: 'pjl24-600',
      date: '2025-03-03',
    }),
    expect.objectContaining({
      id: 'dosleg:rap:116780',
      chamber: 'senat',
      dossier_id: null,
      date: '2025-03-04',
      official_url: rapUrl,
    }),
    expect.objectContaining({
      id: 'DECLANR5L17B2247-N0',
      chamber: 'assemblee',
      dossier_id: 'DLR5L17N61',
      date: '2025-03-05',
      official_url: declUrl,
    }),
    expect.objectContaining({
      id: 'MIONANR5L17B2247-N16',
      chamber: 'assemblee',
      dossier_id: 'DLR5L17N61',
      date: '2025-03-05',
      official_url: mionUrl,
    }),
  ];

  for (const lookupId of ['DLR5L17N60', 'pjl24-600']) {
    const result = await runToolContract(getDossierTool, {
      id: lookupId,
      sections: ['texts', 'event_texts'],
    });
    expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      found: true,
      dossier: {
        id: lookupId,
        link_source: 'senatChemin',
        texts: expectedTexts,
      },
    });
    const dossier = (result.structuredContent as { dossier: { texts: unknown[] } }).dossier;
    expect(dossier.texts).toHaveLength(6);

    const { body, text: rendered } = parseFencedJson(result);
    expect(body).toMatchObject({ dossier: { texts: expectedTexts } });
    expect(rendered).toContain(`](<${rapUrl}>)`);
    expect(rendered).toContain(`](<${declUrl}>)`);
    expect(rendered).toContain(`](<${mionUrl}>)`);
    expect(rendered).not.toContain('Faux homonyme autre chambre');
  }

  // Dossier whose only event_texts link points to a missing text row returns empty texts
  const orphanOnly = await runToolContract(getDossierTool, {
    id: 'DLR5L17N62',
    sections: ['texts', 'event_texts'],
  });
  expect(orphanOnly.isError).toBeFalsy();
  expect(orphanOnly.structuredContent).toMatchObject({
    found: true,
    dossier: { id: 'DLR5L17N62', texts: [] },
  });
});

it('links multi-dossier censure votes across search, detail, bridged dossiers, and v2 fallback', async () => {
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,procedure,state,last_date) VALUES
        ('fixture','v1','assemblee','DLR5L17N52428','Projet de loi de finances pour 2026','loi_de_finances','promulgated','2026-02-02'),
        ('fixture','v1','senat','pjlf2026','Projet de loi de finances pour 2026','loi_de_finances','promulgated','2026-02-02'),
        ('fixture','v1','assemblee','DLR5L17N53597','Engagement 49.3 partie 1 PLF 2026','responsabilite_gouvernementale',NULL,'2026-01-23'),
        ('fixture','v1','assemblee','DLR5L17N53619','Engagement 49.3 partie 2 PLF 2026','responsabilite_gouvernementale',NULL,'2026-01-27'),
        ('fixture','v1','assemblee','DLR5L17N53689','Engagement 49.3 lecture définitive PLF 2026','responsabilite_gouvernementale',NULL,'2026-02-02'),
        ('fixture','v1','assemblee','DLR5L17N59999','Dossier sans scrutin','proposition_de_loi','in_progress','2026-02-02');
      INSERT INTO dossier_bridge VALUES ('DLR5L17N52428','pjlf2026','senatChemin');
      INSERT INTO votes(source_id,revision,chamber,id,number,date,title,outcome,vote_type,dossier_id,vote_link,official_url) VALUES
        ('fixture','v1','assemblee','VTANR5L17V4241','4241','2025-11-21','Première partie du PLF 2026','rejected','solennel','DLR5L17N52428','acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/4241'),
        ('fixture','v1','assemblee','VTANR5L17V5154','5154','2026-01-23','Motion de censure 1 (partie 1)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5154'),
        ('fixture','v1','assemblee','VTANR5L17V5155','5155','2026-01-23','Motion de censure 2 (partie 1)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5155'),
        ('fixture','v1','assemblee','VTANR5L17V5193','5193','2026-01-27','Motion de censure 1 (partie 2)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5193'),
        ('fixture','v1','assemblee','VTANR5L17V5194','5194','2026-01-27','Motion de censure 2 (partie 2)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5194'),
        ('fixture','v1','assemblee','VTANR5L17V5284','5284','2026-02-02','Motion de censure 1 (lecture définitive)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5284'),
        ('fixture','v1','assemblee','VTANR5L17V5285','5285','2026-02-02','Motion de censure 2 (lecture définitive)','rejected','censure',NULL,'acte_vote_ref','https://www.assemblee-nationale.fr/dyn/17/scrutins/5285'),
        ('fixture','v1','senat','scr2025-99','99','2025-12-15','Ensemble du PLF 2026 au Sénat','adopted',NULL,'pjlf2026','date_seance','https://www.senat.fr/scrutin-public/2025/scr2025-99.html'),
        ('fixture','v1','assemblee','VTANR5L17V9001','9001','2026-02-03','Scrutin sans dossier','adopted','ordinaire',NULL,NULL,'https://www.assemblee-nationale.fr/dyn/17/scrutins/9001');
      INSERT INTO vote_dossiers(source_id,revision,chamber,vote_id,dossier_id,vote_link) VALUES
        ('fixture','v1','assemblee','VTANR5L17V4241','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5154','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5154','DLR5L17N53597','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5155','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5155','DLR5L17N53597','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5193','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5193','DLR5L17N53619','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5194','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5194','DLR5L17N53619','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5284','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5284','DLR5L17N53689','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5285','DLR5L17N52428','acte_vote_ref'),
        ('fixture','v1','assemblee','VTANR5L17V5285','DLR5L17N53689','acte_vote_ref'),
        ('fixture','v1','senat','scr2025-99','pjlf2026','date_seance');
    `);
  });

  // All 6 censure votes found via PLF 2026 dossier_id
  const censure = await runToolContract(searchVotesTool, {
    dossier_id: 'DLR5L17N52428',
    type: 'censure',
  });
  expect(censure.isError, JSON.stringify(censure.structuredContent)).toBeFalsy();
  const censureData = censure.structuredContent as {
    total: number;
    next_offset: number | null;
    items: Array<{
      id: string;
      dossier_id: string | null;
      dossier_ids: string[];
      vote_link: string | null;
    }>;
  };
  expect(censureData.total).toBe(6);
  expect(censureData.next_offset).toBeNull();
  expect(
    censureData.items.map((row) => ({
      id: row.id,
      dossier_id: row.dossier_id,
      dossier_ids: row.dossier_ids,
      vote_link: row.vote_link,
    })),
  ).toEqual([
    {
      id: 'VTANR5L17V5284',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53689'],
      vote_link: 'acte_vote_ref',
    },
    {
      id: 'VTANR5L17V5285',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53689'],
      vote_link: 'acte_vote_ref',
    },
    {
      id: 'VTANR5L17V5193',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53619'],
      vote_link: 'acte_vote_ref',
    },
    {
      id: 'VTANR5L17V5194',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53619'],
      vote_link: 'acte_vote_ref',
    },
    {
      id: 'VTANR5L17V5154',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53597'],
      vote_link: 'acte_vote_ref',
    },
    {
      id: 'VTANR5L17V5155',
      dossier_id: null,
      dossier_ids: ['DLR5L17N52428', 'DLR5L17N53597'],
      vote_link: 'acte_vote_ref',
    },
  ]);
  const censureContent = parseFencedJson(censure).body as { items: typeof censureData.items };
  expect(censureContent.items.map((row) => row.dossier_ids)).toEqual(
    censureData.items.map((row) => row.dossier_ids),
  );

  // Bridged dossier lookups from either chamber return the exact same 8 deduplicated votes
  const expectedPlfIds = [
    'VTANR5L17V5284',
    'VTANR5L17V5285',
    'VTANR5L17V5193',
    'VTANR5L17V5194',
    'VTANR5L17V5154',
    'VTANR5L17V5155',
    'scr2025-99',
    'VTANR5L17V4241',
  ];
  for (const lookupId of ['DLR5L17N52428', 'pjlf2026']) {
    const searched = await runToolContract(searchVotesTool, { dossier_id: lookupId });
    expect(searched.isError).toBeFalsy();
    const sData = searched.structuredContent as {
      total: number;
      items: Array<{ id: string; dossier_ids: string[] }>;
    };
    expect(sData.total).toBe(8);
    expect(sData.items.map((row) => row.id)).toEqual(expectedPlfIds);

    const detail = await runToolContract(getDossierTool, { id: lookupId, sections: ['votes'] });
    expect(detail.isError).toBeFalsy();
    const dData = (
      detail.structuredContent as {
        dossier: {
          votes: Array<{ id: string; vote_link: string | null }>;
          vote_total: number;
          vote_continuation: unknown;
        };
      }
    ).dossier;
    expect(dData.vote_total).toBe(8);
    expect(dData.vote_continuation).toBeNull();
    expect(dData.votes.map((row) => row.id)).toEqual(expectedPlfIds);
    expect(dData.votes[0]?.vote_link).toBe('acte_vote_ref');
  }

  // Each 49.3 engagement dossier lists its 2 censure votes in both getDossier and searchVotes
  for (const [engagementId, pair] of [
    ['DLR5L17N53597', ['VTANR5L17V5154', 'VTANR5L17V5155']],
    ['DLR5L17N53619', ['VTANR5L17V5193', 'VTANR5L17V5194']],
    ['DLR5L17N53689', ['VTANR5L17V5284', 'VTANR5L17V5285']],
  ] as const) {
    const detail = await runToolContract(getDossierTool, {
      id: engagementId,
      sections: ['votes'],
    });
    expect(detail.isError).toBeFalsy();
    const dData = (
      detail.structuredContent as {
        dossier: { votes: Array<{ id: string }>; vote_total: number; vote_continuation: unknown };
      }
    ).dossier;
    expect(dData.vote_total).toBe(2);
    expect(dData.vote_continuation).toBeNull();
    expect(dData.votes.map((row) => row.id)).toEqual([...pair]);

    const searched = await runToolContract(searchVotesTool, { dossier_id: engagementId });
    expect(searched.isError).toBeFalsy();
    const sData = searched.structuredContent as { total: number; items: Array<{ id: string }> };
    expect(sData.total).toBe(2);
    expect(sData.items.map((row) => row.id)).toEqual([...pair]);
  }

  // getVote: multi-dossier, single-dossier (Assemblée + Sénat), and unlinked votes on both surfaces
  for (const [voteId, expectedDossierId, expectedDossierIds, expectedLink] of [
    ['VTANR5L17V5154', null, ['DLR5L17N52428', 'DLR5L17N53597'], 'acte_vote_ref'],
    ['VTANR5L17V4241', 'DLR5L17N52428', ['DLR5L17N52428'], 'acte_vote_ref'],
    ['scr2025-99', 'pjlf2026', ['pjlf2026'], 'date_seance'],
    ['VTANR5L17V9001', null, [], null],
  ] as const) {
    const res = await runToolContract(getVoteTool, { id: voteId });
    expect(res.isError).toBeFalsy();
    const vote = (
      res.structuredContent as {
        vote: {
          dossier_id: string | null;
          dossier_ids: string[];
          vote_link: string | null;
        };
      }
    ).vote;
    expect(vote.dossier_id).toBe(expectedDossierId);
    expect(vote.dossier_ids).toEqual([...expectedDossierIds]);
    expect(vote.vote_link).toBe(expectedLink);
    const contentVote = (parseFencedJson(res).body as { vote: typeof vote }).vote;
    expect(contentVote.dossier_ids).toEqual([...expectedDossierIds]);
  }

  // Unlinked vote in searchVotes returns dossier_ids: []
  const unlinkedSearch = await runToolContract(searchVotesTool, {
    from_date: '2026-02-03',
    to_date: '2026-02-03',
  });
  expect(unlinkedSearch.isError).toBeFalsy();
  const unlinkedItems = (
    unlinkedSearch.structuredContent as {
      items: Array<{ id: string; dossier_id: string | null; dossier_ids: string[] }>;
    }
  ).items;
  expect(unlinkedItems).toHaveLength(1);
  expect(unlinkedItems[0]?.id).toBe('VTANR5L17V9001');
  expect(unlinkedItems[0]?.dossier_id).toBeNull();
  expect(unlinkedItems[0]?.dossier_ids).toEqual([]);

  // Boundaries: empty result, limit cap, offset past end, chamber/type conflict
  const emptyDossier = await runToolContract(searchVotesTool, {
    dossier_id: 'DLR5L17N59999',
    limit: 101,
  });
  expect(emptyDossier.isError).toBeFalsy();
  expect(emptyDossier.structuredContent).toMatchObject({
    total: 0,
    items: [],
    next_offset: null,
    effective_limit: 100,
  });
  const pastEnd = await runToolContract(searchVotesTool, {
    dossier_id: 'DLR5L17N53597',
    offset: 5,
  });
  expect(pastEnd.isError).toBeFalsy();
  expect(pastEnd.structuredContent).toMatchObject({
    total: 2,
    items: [],
    next_offset: null,
  });
  const chamberConflict = await runToolContract(searchVotesTool, {
    chamber: 'senat',
    type: 'censure',
  });
  expect(chamberConflict.isError).toBe(true);
  expect(chamberConflict.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_selector' } },
  });

  // Legacy v2 snapshot fallback (no vote_dossiers table): stays readable and falls back to votes.dossier_id
  await editToolSnapshot((db) => {
    db.exec('DROP TABLE IF EXISTS vote_dossiers;');
  });
  const v2Search = await runToolContract(searchVotesTool, { dossier_id: 'DLR5L17N52428' });
  expect(v2Search.isError).toBeFalsy();
  const v2Items = (
    v2Search.structuredContent as {
      total: number;
      items: Array<{ id: string; dossier_id: string | null; dossier_ids: string[] }>;
    }
  ).items;
  expect(v2Items.map((row) => ({ id: row.id, dossier_ids: row.dossier_ids }))).toEqual([
    { id: 'scr2025-99', dossier_ids: ['pjlf2026'] },
    { id: 'VTANR5L17V4241', dossier_ids: ['DLR5L17N52428'] },
  ]);
  const v2SingleVote = await runToolContract(getVoteTool, { id: 'VTANR5L17V4241' });
  expect(
    (v2SingleVote.structuredContent as { vote: { dossier_ids: string[] } }).vote.dossier_ids,
  ).toEqual(['DLR5L17N52428']);
  const v2UnlinkedVote = await runToolContract(getVoteTool, { id: 'VTANR5L17V9001' });
  expect(
    (v2UnlinkedVote.structuredContent as { vote: { dossier_ids: string[] } }).vote.dossier_ids,
  ).toEqual([]);
  const v2Dossier = await runToolContract(getDossierTool, {
    id: 'DLR5L17N52428',
    sections: ['votes'],
  });
  expect(v2Dossier.isError).toBeFalsy();
  const v2DossierVotes = (
    v2Dossier.structuredContent as {
      dossier: { vote_total: number; votes: Array<{ id: string }> };
    }
  ).dossier;
  expect(v2DossierVotes.vote_total).toBe(2);
  expect(v2DossierVotes.votes.map((row) => row.id)).toEqual(['scr2025-99', 'VTANR5L17V4241']);
});

it('derives Assemblée conclusion and vote_ids on timeline events and supports compact projection', async () => {
  const rawSenatUrl = 'https://www.senat.fr/leg/pjl25-900.html';
  await editToolSnapshot((db) => {
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title,state,last_date) VALUES
        ('fixture','v1','assemblee','DLR5L17N70','Budget compact test','in_progress','2026-02-19'),
        ('fixture','v1','senat','pjl25-700','Budget compact test','in_progress','2026-02-19');
      INSERT INTO dossier_bridge VALUES ('DLR5L17N70','pjl25-700','senatChemin');
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,parent_id,ordinal,code,date,label,organ_id,detail) VALUES
        ('fixture','v1','assemblee','DLR5L17N70','L17-UNDATED',NULL,0,'AN1',NULL,'Première lecture','PO838901','{"@xsi:type":"Etape_Type","statutConclusion":{"@xsi:nil":"true"},"voteRefs":null}'),
        ('fixture','v1','assemblee','DLR5L17N70','L17-VD228892DEC','L17-UNDATED',1,'AN1-DEBATS-DEC','2025-11-21','Décision','PO838901','{"@xsi:type":"Decision_Type","uid":"L17-VD228892DEC","statutConclusion":{"fam_code":"TSORTF07","libelle":"rejeté"},"voteRefs":{"voteRef":"VTANR5L17V4241"}}'),
        ('fixture','v1','assemblee','DLR5L17N70','L17-MOTION','L17-UNDATED',2,'ANNLEC-MOTION-VOTE','2025-11-21','Vote sur motion','PO838901','{"@xsi:type":"MotionCensure_Type","voteRefs":{"voteRef":[{"#text":"vtanr5l17v5154"},"VTANR5L17V5154",{"@xsi:nil":"true"},"  VTANR5L17V5155  "]}}'),
        ('fixture','v1','assemblee','DLR5L17N70','L17-EMPTY-DEC','L17-UNDATED',3,'AN1-DEBATS-DEC','2025-12-01','Décision vide','PO838901','{"@xsi:type":"Decision_Type","statutConclusion":{"fam_code":{"@xsi:nil":"true"},"libelle":"   "},"voteRefs":{"voteRef":[]}}'),
        ('fixture','v1','assemblee','DLR5L17N70','L17-CC','L17-UNDATED',4,'CC-CONCLUSION','2026-02-19','Conclusion CC','PO120000','{"@xsi:type":"ConclusionEtapeCC_Type","statutConclusion":{"fam_code":{"#text":" TCD02 "},"libelle":{"#text":" Partiellement conforme "}}}'),
        ('fixture','v1','senat','pjl25-700','texte:700','lecass:700',5,'oritxt:7','2025-12-15','Texte Sénat','dosleg:100','{"official_url":"${rawSenatUrl}","statutConclusion":{"fam_code":"SHOULD_NOT_DERIVE","libelle":"ignored"},"voteRefs":{"voteRef":"VTANR5L17V9999"}}');
    `);
  });

  // Default (omitted) and explicit 'full' keep raw fields + dossier_id + ordinal and add derived Assemblée fields
  for (const args of [
    { id: 'DLR5L17N70', sections: ['timeline' as const] },
    { id: 'DLR5L17N70', sections: ['timeline' as const], timeline_detail: 'full' as const },
  ]) {
    const res = await runToolContract(getDossierTool, args);
    expect(res.isError, JSON.stringify(res.structuredContent)).toBeFalsy();
    const timeline = (res.structuredContent as { dossier: { timeline: Record<string, unknown>[] } })
      .dossier.timeline;
    expect(timeline.map((e) => e.event_id)).toEqual([
      'L17-VD228892DEC',
      'L17-MOTION',
      'L17-EMPTY-DEC',
      'texte:700',
      'L17-CC',
      'L17-UNDATED',
    ]);
    expect(timeline[0]).toMatchObject({
      dossier_id: 'DLR5L17N70',
      event_id: 'L17-VD228892DEC',
      ordinal: 1,
      '@xsi:type': 'Decision_Type',
      conclusion: 'rejeté',
      conclusion_code: 'TSORTF07',
      vote_ids: ['VTANR5L17V4241'],
    });
    expect(timeline[1]).toMatchObject({
      event_id: 'L17-MOTION',
      vote_ids: ['VTANR5L17V5154', 'VTANR5L17V5155'],
    });
    expect(timeline[1]).not.toHaveProperty('conclusion');
    expect(timeline[1]).not.toHaveProperty('conclusion_code');
    expect(timeline[2]).not.toHaveProperty('conclusion');
    expect(timeline[2]).not.toHaveProperty('conclusion_code');
    expect(timeline[2]).not.toHaveProperty('vote_ids');
    expect(timeline[3]).toMatchObject({
      event_id: 'texte:700',
      chamber: 'senat',
      official_url: rawSenatUrl,
    });
    expect(timeline[3]).not.toHaveProperty('conclusion');
    expect(timeline[3]).not.toHaveProperty('conclusion_code');
    expect(timeline[3]).not.toHaveProperty('vote_ids');
    expect(timeline[4]).toMatchObject({
      event_id: 'L17-CC',
      conclusion: 'Partiellement conforme',
      conclusion_code: 'TCD02',
    });
    expect(timeline[4]).not.toHaveProperty('vote_ids');
    expect(timeline[5]).not.toHaveProperty('conclusion');
    expect(timeline[5]).not.toHaveProperty('conclusion_code');
    expect(timeline[5]).not.toHaveProperty('vote_ids');

    const { body, text } = parseFencedJson(res);
    expect((body as { dossier: { timeline: unknown[] } }).dossier.timeline).toEqual(timeline);
    expect(text).toContain(`](<${rawSenatUrl}>)`);
  }

  // 'compact' returns only the core fields + present derived fields, preserving sort order and stripping raw detail URLs on both surfaces
  const compact = await runToolContract(getDossierTool, {
    id: 'DLR5L17N70',
    sections: ['timeline'],
    timeline_detail: 'compact',
  });
  expect(compact.isError, JSON.stringify(compact.structuredContent)).toBeFalsy();
  const compactTimeline = (
    compact.structuredContent as { dossier: { timeline: Record<string, unknown>[] } }
  ).dossier.timeline;
  expect(compactTimeline).toEqual([
    {
      event_id: 'L17-VD228892DEC',
      chamber: 'assemblee',
      parent_id: 'L17-UNDATED',
      date: '2025-11-21',
      code: 'AN1-DEBATS-DEC',
      label: 'Décision',
      organ_id: 'PO838901',
      conclusion: 'rejeté',
      conclusion_code: 'TSORTF07',
      vote_ids: ['VTANR5L17V4241'],
    },
    {
      event_id: 'L17-MOTION',
      chamber: 'assemblee',
      parent_id: 'L17-UNDATED',
      date: '2025-11-21',
      code: 'ANNLEC-MOTION-VOTE',
      label: 'Vote sur motion',
      organ_id: 'PO838901',
      vote_ids: ['VTANR5L17V5154', 'VTANR5L17V5155'],
    },
    {
      event_id: 'L17-EMPTY-DEC',
      chamber: 'assemblee',
      parent_id: 'L17-UNDATED',
      date: '2025-12-01',
      code: 'AN1-DEBATS-DEC',
      label: 'Décision vide',
      organ_id: 'PO838901',
    },
    {
      event_id: 'texte:700',
      chamber: 'senat',
      parent_id: 'lecass:700',
      date: '2025-12-15',
      code: 'oritxt:7',
      label: 'Texte Sénat',
      organ_id: 'dosleg:100',
    },
    {
      event_id: 'L17-CC',
      chamber: 'assemblee',
      parent_id: 'L17-UNDATED',
      date: '2026-02-19',
      code: 'CC-CONCLUSION',
      label: 'Conclusion CC',
      organ_id: 'PO120000',
      conclusion: 'Partiellement conforme',
      conclusion_code: 'TCD02',
    },
    {
      event_id: 'L17-UNDATED',
      chamber: 'assemblee',
      parent_id: null,
      date: null,
      code: 'AN1',
      label: 'Première lecture',
      organ_id: 'PO838901',
    },
  ]);
  const { body: compactBody, text: compactText } = parseFencedJson(compact);
  expect((compactBody as { dossier: { timeline: unknown[] } }).dossier.timeline).toEqual(
    compactTimeline,
  );
  expect(compactText).not.toContain(rawSenatUrl);

  // Accepted as a no-op when sections omits timeline, and on unknown well-formed IDs
  const noOp = await runToolContract(getDossierTool, {
    id: 'DLR5L17N70',
    sections: [],
    timeline_detail: 'compact',
  });
  expect(noOp.isError).toBeFalsy();
  expect(noOp.structuredContent).toMatchObject({
    found: true,
    dossier: { id: 'DLR5L17N70', link_source: 'senatChemin' },
  });
  const missing = await runToolContract(getDossierTool, {
    id: 'DLR5L17N999999',
    timeline_detail: 'compact',
  });
  expect(missing.isError).toBeFalsy();
  expect(missing.structuredContent).toMatchObject({ found: false, dossier: null });

  // Invalid timeline_detail fails argument validation
  const badDetail: Record<string, unknown> = { timeline_detail: 'summary' };
  const invalidDetail = await runToolContract(getDossierTool, { id: 'DLR5L17N70', ...badDetail });
  expect(invalidDetail.isError).toBe(true);
  expect(invalidDetail.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });

  // #56: id description clarifies non-dossier families without adding JSON schema regex constraints
  const idDesc = getDossierTool.input.shape.id.description ?? '';
  expect(idDesc).toContain('DLR');
  expect(idDesc).toContain('signet');
  expect(idDesc).toMatch(/not.*member.*vote.*text.*amendment/i);
});
