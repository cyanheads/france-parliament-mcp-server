/** @fileoverview Exercise Assemblée JSON batching through a real archive reader. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readAssemblee } from '../../src/services/assemblee/read-assemblee.js';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import { record } from '../../src/services/parliament/queries.js';
import { amendmentColumns, initializeSchema } from '../../src/services/parliament/schema.js';
import type { SourceRow } from '../../src/services/parliament/source-contract.js';
import { jsonArchive } from './archive-fixture.js';

it('rejects an oversized archive record before it can be normalized', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-assemblee-record-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'AMO20.json.zip');
    await writeFile(
      path,
      jsonArchive({
        'json/organe/PO1.json': { organe: { uid: 'PO1', libelle: 'é'.repeat(4 * 1024 ** 2) } },
      }),
    );
    const records = readAssemblee({
      sourceId: 'an-amo20',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    });
    try {
      await expect(records.next().then(({ done }) => done)).rejects.toThrow(
        'exceeds 8388608 bytes',
      );
    } finally {
      await records.return(undefined);
    }
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('emits an additional batch after the 1,000-row boundary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-assemblee-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'AMO20.json.zip');
    await writeFile(
      path,
      jsonArchive({
        'json/organe/PO1.json': { organe: { uid: 'PO1', libelle: 'Groupe exemple' } },
        ...Object.fromEntries(
          Array.from({ length: 1001 }, (_, index) => {
            const id = `PA${index + 1}`;
            return [
              `json/acteur/${id}.json`,
              {
                acteur: {
                  uid: id,
                  etatCivil: { ident: { prenom: 'Prénom', nom: `Acteur ${index + 1}` } },
                },
              },
            ];
          }),
        ),
      }),
    );
    const input = {
      sourceId: 'an-amo20' as const,
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    };
    const sizes: number[] = [];
    const tails: unknown[] = [];
    for await (const batch of readAssemblee(input)) {
      if (batch.table !== 'members') continue;
      sizes.push(batch.rows.length);
      tails.push(batch.rows.at(-1)?.id ?? '');
      expect(batch).toMatchObject({ sourceId: 'an-amo20', revision: 'fixture' });
    }
    expect(sizes).toEqual([1000, 1]);
    expect(tails).toEqual(['PA1000', 'PA1001']);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('unpacks dysfonctionnement corrections into per-voter rows and labels known causePositionVote codes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-assemblee-votes-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    db.exec(
      `CREATE TABLE amendments (${Object.entries(amendmentColumns)
        .map(([column, type]) => `"${column}" ${type}`)
        .join(',')});`,
    );
    initializeSchema(db);
    const path = join(dir, 'Scrutins.json.zip');
    await writeFile(
      path,
      jsonArchive({
        'json/VTANR5L17V5193.json': {
          scrutin: {
            uid: 'VTANR5L17V5193',
            numero: '5193',
            legislature: '17',
            dateScrutin: '2026-01-27',
            typeVote: { codeTypeVote: 'MOC', libelleTypeVote: 'motion de censure' },
            sort: { code: 'rejeté' },
            titre: 'la motion de censure',
            ventilationVotes: {
              organe: {
                groupes: {
                  groupe: {
                    organeRef: 'PO845407',
                    vote: {
                      positionMajoritaire: 'pour',
                      decompteVoix: { pour: '0', contre: '0', abstentions: '0', nonVotants: '4' },
                      decompteNominatif: {
                        nonVotants: {
                          votant: [
                            { acteurRef: 'PA1', causePositionVote: 'PAN' },
                            { acteurRef: 'PA2', causePositionVote: 'MG' },
                            { acteurRef: 'PA3', causePositionVote: 'PSE' },
                            { acteurRef: 'PA4', causePositionVote: 'AUTRE' },
                          ],
                        },
                      },
                    },
                  },
                },
              },
            },
            miseAuPoint: {
              dysfonctionnement: {
                nonVotants: null,
                pour: {
                  votant: {
                    acteurRef: 'PA610968',
                    mandatRef: 'PM840381',
                    parDelegation: 'false',
                    numPlace: '516',
                  },
                },
                contre: null,
                abstentions: null,
                nonVotantsVolontaires: null,
              },
            },
          },
        },
        'json/VTANR5L17V5194.json': {
          scrutin: {
            uid: 'VTANR5L17V5194',
            numero: '5194',
            legislature: '17',
            dateScrutin: '2026-01-28',
            typeVote: { codeTypeVote: 'SPO', libelleTypeVote: 'scrutin public ordinaire' },
            sort: { code: 'adopté' },
            titre: 'test dysfonctionnement complet',
            miseAuPoint: {
              pours: {
                votant: {
                  acteurRef: 'PA10',
                  mandatRef: 'PM10',
                  parDelegation: 'false',
                  numPlace: '10',
                },
              },
              dysfonctionnement: {
                pour: {
                  votant: [
                    {
                      acteurRef: 'PA11',
                      mandatRef: 'PM11',
                      parDelegation: 'false',
                      numPlace: '11',
                    },
                    {
                      acteurRef: 'PA12',
                      mandatRef: 'PM12',
                      parDelegation: 'true',
                      numPlace: '12',
                    },
                  ],
                },
                contre: { votant: { acteurRef: 'PA13', numPlace: '13' } },
                abstentions: { votant: { acteurRef: 'PA14', numPlace: '14' } },
                nonVotants: { votant: { acteurRef: 'PA15', numPlace: '15' } },
                nonVotantsVolontaires: { votant: { acteurRef: 'PA16', numPlace: '16' } },
                motif: 'panne boitier',
                noteNil: { '@xsi:nil': 'true' },
              },
            },
          },
        },
        'json/VTANR5L17V5195.json': {
          scrutin: {
            uid: 'VTANR5L17V5195',
            numero: '5195',
            legislature: '17',
            dateScrutin: '2026-01-29',
            typeVote: { codeTypeVote: 'SPS', libelleTypeVote: 'scrutin public solennel' },
            sort: { code: 'adopté' },
            titre: 'test dysfonctionnement vide',
            miseAuPoint: {
              dysfonctionnement: {
                nonVotants: null,
                pour: null,
                contre: null,
                abstentions: null,
                nonVotantsVolontaires: null,
              },
            },
          },
        },
      }),
    );

    const corrections: SourceRow<'vote_corrections'>[] = [];
    const references: SourceRow<'reference_values'>[] = [];
    for await (const batch of readAssemblee({
      sourceId: 'an-scrutins',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    })) {
      if (batch.table === 'vote_corrections') corrections.push(...batch.rows);
      if (batch.table === 'reference_values') references.push(...batch.rows);
    }

    const decoded = corrections.map((row) => record(row));
    expect(decoded.filter((row) => row.vote_id === 'VTANR5L17V5193')).toEqual([
      {
        acteurRef: 'PA610968',
        mandatRef: 'PM840381',
        parDelegation: 'false',
        numPlace: '516',
        source_position: 'dysfonctionnement.pour',
        position: 'pour',
        vote_id: 'VTANR5L17V5193',
        chamber: 'assemblee',
        ordinal: 0,
      },
    ]);

    expect(decoded.filter((row) => row.vote_id === 'VTANR5L17V5194')).toEqual([
      {
        acteurRef: 'PA10',
        mandatRef: 'PM10',
        parDelegation: 'false',
        numPlace: '10',
        source_position: 'pours',
        position: 'pour',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 0,
      },
      {
        acteurRef: 'PA11',
        mandatRef: 'PM11',
        parDelegation: 'false',
        numPlace: '11',
        source_position: 'dysfonctionnement.pour',
        position: 'pour',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 1,
      },
      {
        acteurRef: 'PA12',
        mandatRef: 'PM12',
        parDelegation: 'true',
        numPlace: '12',
        source_position: 'dysfonctionnement.pour',
        position: 'pour',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 2,
      },
      {
        acteurRef: 'PA13',
        numPlace: '13',
        source_position: 'dysfonctionnement.contre',
        position: 'contre',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 3,
      },
      {
        acteurRef: 'PA14',
        numPlace: '14',
        source_position: 'dysfonctionnement.abstentions',
        position: 'abstention',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 4,
      },
      {
        acteurRef: 'PA15',
        numPlace: '15',
        source_position: 'dysfonctionnement.nonVotants',
        position: 'non_votant',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 5,
      },
      {
        acteurRef: 'PA16',
        numPlace: '16',
        source_position: 'dysfonctionnement.nonVotantsVolontaires',
        position: 'non_votant',
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 6,
      },
      {
        dysfonctionnement: { motif: 'panne boitier' },
        vote_id: 'VTANR5L17V5194',
        chamber: 'assemblee',
        ordinal: 7,
      },
    ]);

    expect(decoded.filter((row) => row.vote_id === 'VTANR5L17V5195')).toEqual([]);

    expect(references).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chamber: 'assemblee',
          topic: 'vote_codes',
          code: 'PAN',
          label: 'Président de l’Assemblée nationale',
        }),
        expect.objectContaining({
          chamber: 'assemblee',
          topic: 'vote_codes',
          code: 'MG',
          label: 'Membre du gouvernement',
        }),
        expect.objectContaining({
          chamber: 'assemblee',
          topic: 'vote_codes',
          code: 'PSE',
          label: 'Président de séance',
        }),
        expect.objectContaining({
          chamber: 'assemblee',
          topic: 'vote_codes',
          code: 'AUTRE',
          label: 'AUTRE',
        }),
        expect.objectContaining({
          chamber: 'assemblee',
          topic: 'vote_codes',
          code: 'MOC',
          label: 'motion de censure',
        }),
      ]),
    );
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('links multi-dossier censure votes in vote_dossiers without dropping conflicts or emitting dangling FKs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-assemblee-vote-dossiers-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    db.exec(
      `CREATE TABLE amendments (${Object.entries(amendmentColumns)
        .map(([column, type]) => `"${column}" ${type}`)
        .join(',')});`,
    );
    initializeSchema(db);
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N52428','Projet de loi de finances pour 2026'),
        ('an-dossiers','v1','assemblee','DLR5L17N53597','Engagement 49.3 partie 1 PLF 2026'),
        ('an-dossiers','v1','assemblee','DLR5L17N53619','Engagement 49.3 partie 2 PLF 2026');
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,ordinal,detail) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N52428','L17-E1',0,'{"voteRefs":{"voteRef":"VTANR5L17V5154"}}'),
        ('an-dossiers','v1','assemblee','DLR5L17N53597','L17-E2',0,'{"voteRefs":{"voteRef":"VTANR5L17V5154"}}'),
        ('an-dossiers','v1','assemblee','DLR5L17N53597','L17-E3',1,'{"voteRefs":{"voteRef":"VTANR5L17V5154"}}'),
        ('an-dossiers','v1','assemblee','DLR5L17N52428','L17-E4',1,'{"voteRefs":{"voteRef":"VTANR5L17V4241"}}'),
        ('an-dossiers','v1','assemblee','DLR5L17N53619','L17-E5',0,'{"voteRefs":{"voteRef":"VTANR5L17V6000"}}');
    `);

    const path = join(dir, 'Scrutins.json.zip');
    await writeFile(
      path,
      jsonArchive({
        'json/VTANR5L17V5154.json': {
          scrutin: {
            uid: 'VTANR5L17V5154',
            numero: '5154',
            legislature: '17',
            dateScrutin: '2026-01-23',
            typeVote: { codeTypeVote: 'MOC', libelleTypeVote: 'motion de censure' },
            sort: { code: 'rejeté' },
            titre: 'la motion de censure 49.3',
            objet: { dossierLegislatif: null },
          },
        },
        'json/VTANR5L17V4241.json': {
          scrutin: {
            uid: 'VTANR5L17V4241',
            numero: '4241',
            legislature: '17',
            dateScrutin: '2025-11-21',
            typeVote: { codeTypeVote: 'SPS', libelleTypeVote: 'scrutin public solennel' },
            sort: { code: 'rejeté' },
            titre: 'première partie du PLF 2026',
          },
        },
        'json/VTANR5L17V6000.json': {
          scrutin: {
            uid: 'VTANR5L17V6000',
            numero: '6000',
            legislature: '17',
            dateScrutin: '2026-01-27',
            typeVote: { codeTypeVote: 'SPO', libelleTypeVote: 'scrutin public ordinaire' },
            sort: { code: 'adopté' },
            titre: 'vote avec dossierRef et acte voteRef distincts',
            objet: { dossierLegislatif: { dossierRef: 'DLR5L17N52428' } },
          },
        },
        'json/VTANR5L17V6001.json': {
          scrutin: {
            uid: 'VTANR5L17V6001',
            numero: '6001',
            legislature: '17',
            dateScrutin: '2026-01-28',
            typeVote: { codeTypeVote: 'SPO', libelleTypeVote: 'scrutin public ordinaire' },
            sort: { code: 'adopté' },
            titre: 'vote avec dossierRef absent',
            objet: { dossierLegislatif: { dossierRef: 'DLR5L16N99999' } },
          },
        },
        'json/VTANR5L17V6002.json': {
          scrutin: {
            uid: 'VTANR5L17V6002',
            numero: '6002',
            legislature: '17',
            dateScrutin: '2026-01-29',
            typeVote: { codeTypeVote: 'SPO', libelleTypeVote: 'scrutin public ordinaire' },
            sort: { code: 'adopté' },
            titre: 'vote sans dossier',
          },
        },
      }),
    );

    const votes: SourceRow<'votes'>[] = [];
    const voteDossiers: SourceRow<'vote_dossiers'>[] = [];
    const skips = new Map<string, number>();
    for await (const b of readAssemblee({
      sourceId: 'an-scrutins',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip(reason, count = 1) {
        skips.set(reason, (skips.get(reason) ?? 0) + count);
      },
    })) {
      if (b.table === 'votes') votes.push(...b.rows);
      if (b.table === 'vote_dossiers') voteDossiers.push(...b.rows);
    }

    const byId = new Map(votes.map((row) => [row.id, row]));
    expect(byId.get('VTANR5L17V5154')).toMatchObject({
      dossier_id: null,
      vote_link: 'acte_vote_ref',
    });
    expect(byId.get('VTANR5L17V4241')).toMatchObject({
      dossier_id: 'DLR5L17N52428',
      vote_link: 'acte_vote_ref',
    });
    expect(byId.get('VTANR5L17V6000')).toMatchObject({
      dossier_id: null,
      vote_link: 'dossier_ref',
    });
    expect(byId.get('VTANR5L17V6001')).toMatchObject({
      dossier_id: null,
      vote_link: null,
    });
    expect(byId.get('VTANR5L17V6002')).toMatchObject({
      dossier_id: null,
      vote_link: null,
    });

    expect(voteDossiers).toEqual([
      {
        vote_id: 'VTANR5L17V5154',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N52428',
        vote_link: 'acte_vote_ref',
      },
      {
        vote_id: 'VTANR5L17V5154',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N53597',
        vote_link: 'acte_vote_ref',
      },
      {
        vote_id: 'VTANR5L17V4241',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N52428',
        vote_link: 'acte_vote_ref',
      },
      {
        vote_id: 'VTANR5L17V6000',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N52428',
        vote_link: 'dossier_ref',
      },
      {
        vote_id: 'VTANR5L17V6000',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N53619',
        vote_link: 'acte_vote_ref',
      },
    ]);
    expect(skips.get('an_conflicting_dossier_vote_refs')).toBeUndefined();
    expect(skips.get('an_orphan_vote_dossier_ref')).toBe(1);
    expect(skips.get('an_vote_without_dossier')).toBe(2);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('infers ordinary Assemblée vote links via unique DiscussionSeancePublique_Type reunionRef without overriding official links or non-ordinary votes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-assemblee-seance-ref-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    db.exec(
      `CREATE TABLE amendments (${Object.entries(amendmentColumns)
        .map(([column, type]) => `"${column}" ${type}`)
        .join(',')});`,
    );
    initializeSchema(db);
    db.exec(`
      INSERT INTO dossiers(source_id,revision,chamber,id,title) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N51670','Droit à l aide à mourir'),
        ('an-dossiers','v1','assemblee','DLR5L17N55223','Texte CMP'),
        ('an-dossiers','v1','assemblee','DLR5L17N52918','Motion 1'),
        ('an-dossiers','v1','assemblee','DLR5L17N52919','Motion 2');
      INSERT INTO dossier_events(source_id,revision,chamber,dossier_id,event_id,ordinal,code,detail) VALUES
        ('an-dossiers','v1','assemblee','DLR5L17N51670','L17-S1',0,'AN2-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDS30307"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N51670','L17-S2',1,'AN2-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":{"#text":"ruanr5l17s2026ids30307"}}'),
        ('an-dossiers','v1','assemblee','DLR5L17N55223','L17-CMP',0,'CMP-DEBATS-AN-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2027IDS31064"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N52918','L17-SH1',0,'AN21-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDS29869"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N52919','L17-SH2',0,'AN21-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDS29869"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N51670','L17-COM',2,'AN1-COM-FOND-REUNION','{"@xsi:type":"DiscussionCommission_Type","reunionRef":"RUANR5L17S2026IDS90001"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N51670','L17-DEC',3,'AN1-DEBATS-DEC','{"@xsi:type":"Decision_Type","reunionRef":"RUANR5L17S2026IDS90002"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N99999','L17-ORPHAN',0,'AN1-DEBATS-SEANCE','{"@xsi:type":"DiscussionSeancePublique_Type","reunionRef":"RUANR5L17S2026IDS90003"}'),
        ('an-dossiers','v1','assemblee','DLR5L17N55223','L17-VREF',1,'AN1-DEBATS-DEC','{"@xsi:type":"Decision_Type","voteRefs":{"voteRef":"VTANR5L17V5809"}}');
    `);

    const makeScrutin = (
      uid: string,
      numero: string,
      codeTypeVote: string | null,
      extra: Record<string, unknown> = {},
    ) => ({
      scrutin: {
        uid,
        numero,
        legislature: '17',
        dateScrutin: '2026-02-19',
        ...(codeTypeVote ? { typeVote: { codeTypeVote, libelleTypeVote: codeTypeVote } } : {}),
        sort: { code: 'rejeté' },
        titre: `Scrutin ${numero}`,
        objet: { dossierLegislatif: null },
        ...extra,
      },
    });

    const path = join(dir, 'Scrutins.json.zip');
    await writeFile(
      path,
      jsonArchive({
        'json/VTANR5L17V5579.json': makeScrutin('VTANR5L17V5579', '5579', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS30307',
        }),
        'json/VTANR5L17V5800.json': makeScrutin('VTANR5L17V5800', '5800', 'SPO', {
          seanceRef: { '#text': 'ruanr5l17s2027ids31064' },
        }),
        'json/VTANR5L17V5801.json': makeScrutin('VTANR5L17V5801', '5801', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS29869',
        }),
        'json/VTANR5L17V5802.json': makeScrutin('VTANR5L17V5802', '5802', 'SPS', {
          seanceRef: 'RUANR5L17S2026IDS30307',
        }),
        'json/VTANR5L17V5803.json': makeScrutin('VTANR5L17V5803', '5803', 'MOC', {
          seanceRef: 'RUANR5L17S2026IDS30307',
        }),
        'json/VTANR5L17V5804.json': makeScrutin('VTANR5L17V5804', '5804', 'AUTRE', {
          seanceRef: 'RUANR5L17S2026IDS30307',
        }),
        'json/VTANR5L17V5805.json': makeScrutin('VTANR5L17V5805', '5805', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS90001',
        }),
        'json/VTANR5L17V5806.json': makeScrutin('VTANR5L17V5806', '5806', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS90002',
        }),
        'json/VTANR5L17V5807.json': makeScrutin('VTANR5L17V5807', '5807', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS90003',
        }),
        'json/VTANR5L17V5808.json': makeScrutin('VTANR5L17V5808', '5808', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS30307',
          objet: { dossierLegislatif: { dossierRef: 'DLR5L17N55223' } },
        }),
        'json/VTANR5L17V5809.json': makeScrutin('VTANR5L17V5809', '5809', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS30307',
        }),
        'json/VTANR5L17V5810.json': makeScrutin('VTANR5L17V5810', '5810', 'SPO', {
          seanceRef: 'RUANR5L17S2026IDS30307',
          objet: { dossierLegislatif: { dossierRef: 'DLR5L16N99999' } },
        }),
      }),
    );

    const votes: SourceRow<'votes'>[] = [];
    const voteDossiers: SourceRow<'vote_dossiers'>[] = [];
    const skips = new Map<string, number>();
    for await (const b of readAssemblee({
      sourceId: 'an-scrutins',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip(reason, count = 1) {
        skips.set(reason, (skips.get(reason) ?? 0) + count);
      },
    })) {
      if (b.table === 'votes') votes.push(...b.rows);
      if (b.table === 'vote_dossiers') voteDossiers.push(...b.rows);
    }

    const byId = new Map(votes.map((row) => [row.id, row]));
    expect(byId.get('VTANR5L17V5579')).toMatchObject({
      dossier_id: 'DLR5L17N51670',
      vote_link: 'seance_ref',
    });
    expect(byId.get('VTANR5L17V5800')).toMatchObject({
      dossier_id: 'DLR5L17N55223',
      vote_link: 'seance_ref',
    });
    expect(byId.get('VTANR5L17V5808')).toMatchObject({
      dossier_id: 'DLR5L17N55223',
      vote_link: 'dossier_ref',
    });
    expect(byId.get('VTANR5L17V5809')).toMatchObject({
      dossier_id: 'DLR5L17N55223',
      vote_link: 'acte_vote_ref',
    });
    for (const unlinked of [
      'VTANR5L17V5801',
      'VTANR5L17V5802',
      'VTANR5L17V5803',
      'VTANR5L17V5804',
      'VTANR5L17V5805',
      'VTANR5L17V5806',
      'VTANR5L17V5807',
      'VTANR5L17V5810',
    ]) {
      expect(byId.get(unlinked), unlinked).toMatchObject({ dossier_id: null, vote_link: null });
    }

    expect(voteDossiers).toEqual([
      {
        vote_id: 'VTANR5L17V5579',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N51670',
        vote_link: 'seance_ref',
      },
      {
        vote_id: 'VTANR5L17V5800',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N55223',
        vote_link: 'seance_ref',
      },
      {
        vote_id: 'VTANR5L17V5808',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N55223',
        vote_link: 'dossier_ref',
      },
      {
        vote_id: 'VTANR5L17V5809',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N55223',
        vote_link: 'acte_vote_ref',
      },
    ]);
    expect(skips.get('an_orphan_vote_dossier_ref')).toBe(1);
    expect(skips.get('an_vote_without_dossier')).toBe(8);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
