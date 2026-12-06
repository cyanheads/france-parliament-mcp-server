/**
 * @fileoverview Synthetic published generation for parliamentary tool contract tests.
 * @module tests/helpers/tool-snapshot
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { afterEach, beforeEach, vi } from 'vitest';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { statusTable } from '../../src/services/mirror/writer-catalog.js';
import { amendmentColumns, initializeSchema } from '../../src/services/parliament/schema.js';

export const memberUrl = 'https://www.senat.fr/senateur/anais_12345a.html';
export const dossierUrl = 'https://www.senat.fr/dossier-legislatif/pjl24-100.html';
export const voteUrl = 'https://www.senat.fr/scrutin-public/2024/scr2024-7.html';
export const amendmentHtml = '<p>Protection des forêts.\n```\nTexte intégral.</p>';

/** Modify the generation installed by toolSnapshot for the current test. */
export async function editToolSnapshot(edit: (db: SqliteHandle) => void): Promise<void> {
  const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
  try {
    edit(db);
  } finally {
    db.close();
  }
}

/** Isolate the production catalog and SQLite readers from the user's mirror. */
export function toolSnapshot(published = true, publishedAt = '2026-12-03T00:00:00Z'): void {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'frparl-tool-'));
    vi.stubEnv('FRPARL_DATA_DIR', dir);
    if (!published) return;
    await mkdir(join(dir, 'generations'));
    const open = await sqliteOpener();
    const catalog = open(join(dir, 'catalog.sqlite'), false);
    try {
      catalog.exec(`CREATE TABLE active (id INTEGER PRIMARY KEY, generation TEXT);
        INSERT INTO active VALUES (1, 'test');
        CREATE TABLE generations (id TEXT PRIMARY KEY, published_at TEXT NOT NULL);
        ${statusTable};`);
      catalog.prepare("INSERT INTO generations VALUES ('test', ?)").run(publishedAt);
      status(catalog, true);
    } finally {
      catalog.close();
    }
    const db = open(join(dir, 'generations', 'test.sqlite'), false);
    try {
      db.exec(`CREATE TABLE amendments (${Object.entries(amendmentColumns)
        .map(([column, type]) => `"${column}" ${type}`)
        .join(',')});
        ${statusTable};`);
      initializeSchema(db);
      status(db, false);
      const insert = (table: string, values: Record<string, SqlValue>) => {
        const keys = ['source_id', 'revision', ...Object.keys(values)];
        db.prepare(
          `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
        ).run('fixture', 'v1', ...Object.values(values));
      };
      insert('members', {
        id: 'PA10',
        chamber: 'assemblee',
        name: 'Émile Anaïs',
        status: 'current',
        department: 'Rhône',
        group_name: 'Groupe Écologie',
        group_code: 'ECO',
        detail: '{"department_code":"69","birth":{"city":"Lyon"}}',
      });
      insert('members', {
        id: 'PA11',
        chamber: 'assemblee',
        name: 'Zélie Exemple',
        status: 'current',
      });
      insert('members', {
        id: '12345A',
        chamber: 'senat',
        name: 'Émile Anaïs',
        status: 'former',
        official_url: memberUrl,
        detail: '{"profession":"Enseignant"}',
      });
      insert('mandates', {
        member_id: 'PA10',
        mandate_id: 'MA10',
        chamber: 'assemblee',
        start_date: '2024-07-01',
        detail: '{"cause":"Élection"}',
      });
      insert('mandates', {
        member_id: '12345A',
        mandate_id: 'MA9',
        chamber: 'senat',
        start_date: '2020-10-01',
        end_date: '2024-06-30',
      });
      insert('memberships', {
        member_id: 'PA10',
        membership_id: 'MC10',
        chamber: 'assemblee',
        kind: 'committee',
        organ_id: 'PO10',
        label: 'Commission Développement durable',
        role: 'Président',
      });
      insert('dossiers', {
        id: 'DLR5L17N10',
        chamber: 'assemblee',
        title: 'Protection des forêts',
        slug: 'protection-forets',
        legislature: '17',
        procedure: 'PJL',
        origin: 'gouvernement',
        state: 'in_progress',
        last_date: '2025-01-01',
      });
      insert('dossiers', {
        id: 'pjl24-100',
        chamber: 'senat',
        title: 'Préservation forestière',
        state: 'promulgated',
        promulgation_date: '2025-02-05',
        jo_number: '31',
        official_url: dossierUrl,
        last_date: '2025-02-06',
        last_stage: 'Promulgation',
      });
      insert('texts', {
        id: 'PRJLANR5L17B0100',
        chamber: 'assemblee',
        dossier_id: 'DLR5L17N10',
        title: 'Texte initial',
      });
      insert('dossier_events', {
        dossier_id: 'DLR5L17N10',
        event_id: 'E1',
        chamber: 'assemblee',
        date: '2025-01-01',
        ordinal: 1,
        label: 'Première lecture',
      });
      insert('dossier_events', {
        dossier_id: 'pjl24-100',
        event_id: 'E2',
        chamber: 'senat',
        date: '2025-02-06',
        ordinal: 2,
        label: 'Promulgation',
        parent_id: 'E1',
      });
      insert('dossier_event_texts', {
        dossier_id: 'DLR5L17N10',
        event_id: 'E1',
        chamber: 'assemblee',
        text_id: 'PRJLANR5L17B0100',
        role: 'depot',
      });
      for (let number = 1; number <= 25; number++) {
        insert('votes', {
          id: `VTANR5L17V${number}`,
          chamber: 'assemblee',
          number,
          date: `2025-01-${String(number).padStart(2, '0')}`,
          title: 'Protection des forêts',
          dossier_id: 'DLR5L17N10',
          outcome: 'adopted',
          vote_type: 'ordinaire',
        });
        insert('vote_dossiers', {
          vote_id: `VTANR5L17V${number}`,
          chamber: 'assemblee',
          dossier_id: 'DLR5L17N10',
        });
      }
      insert('votes', {
        id: 'scr2024-7',
        chamber: 'senat',
        number: 7,
        date: '2025-02-01',
        title: 'Protection des forêts',
        dossier_id: 'pjl24-100',
        outcome: 'rejected',
        official_url: voteUrl,
        detail: '{"tallies":{"pour":1,"contre":2}}',
      });
      insert('vote_dossiers', {
        vote_id: 'scr2024-7',
        chamber: 'senat',
        dossier_id: 'pjl24-100',
      });
      insert('vote_positions', {
        vote_id: 'VTANR5L17V25',
        member_id: 'PA10',
        chamber: 'assemblee',
        position: 'pour',
        group_code: 'ECO',
        group_key: 'PO20',
      });
      insert('vote_positions', {
        vote_id: 'scr2024-7',
        member_id: '12345A',
        chamber: 'senat',
        position: 'pour',
        group_code: 'ECO',
        delegation: 1,
        status: 'délégué',
      });
      insert('vote_positions', {
        vote_id: 'scr2024-7',
        member_id: '12346A',
        chamber: 'senat',
        position: 'contre',
        group_code: 'ECO',
      });
      insert('vote_groups', {
        vote_id: 'scr2024-7',
        chamber: 'senat',
        group_key: 'ECO',
        group_code: 'ECO',
        label: 'Groupe Écologie',
        majority: 'contre',
        provenance: 'derived',
      });
      insert('vote_corrections', {
        vote_id: 'scr2024-7',
        chamber: 'senat',
        ordinal: 0,
        detail: '{"member_id":"12345A","position":"pour"}',
      });
      insert('vote_amendments', {
        vote_id: 'scr2024-7',
        chamber: 'senat',
        number: 'I-7',
        amendment_id: 'senat:amd:7',
      });
      insert('amendments', {
        id: 'senat:amd:7',
        chamber: 'senat',
        number: 'I-7',
        public_text_id: 'senat:2024:100',
        dossier_id: 'pjl24-100',
        article: 'Après article 4',
        author_id: '12346A',
        cosigner_count: 1,
        filing_date: '2025-01-31',
        stage: 'séance',
        raw_fate: 'Sort inédit',
        dispositif: amendmentHtml,
        expose: 'Motif des forêts',
        search_text: 'Protection des forêts Motif des forêts',
      });
      insert('amendment_signers', {
        amendment_id: 'senat:amd:7',
        chamber: 'senat',
        ordinal: 1,
        member_id: '12345A',
        name: 'Émile Anaïs',
        role: 'cosigner',
      });
      insert('amendment_relations', {
        amendment_id: 'senat:amd:7',
        chamber: 'senat',
        kind: 'discussion_commune',
        related_id: 'senat:amd:8',
      });
      insert('reference_values', {
        topic: 'act_codes',
        chamber: 'assemblee',
        code: 'DEPOT',
        label: 'Dépôt',
        detail: '{"parent":{"code":"LECTURE"}}',
      });
      db.exec(`INSERT INTO member_bridge VALUES ('PA10', '12345A');
        INSERT INTO dossier_bridge VALUES ('DLR5L17N10', 'pjl24-100', 'senatChemin');
        INSERT INTO coverage VALUES ('senat','votes',NULL,'2025-02-01','2025-02-01',1);
        INSERT INTO members_fts(members_fts) VALUES ('rebuild');
        INSERT INTO dossiers_fts(dossiers_fts) VALUES ('rebuild');
        INSERT INTO votes_fts(votes_fts) VALUES ('rebuild');
        INSERT INTO amendment_articles(amendment_articles) VALUES ('rebuild');
        CREATE VIRTUAL TABLE amendments_fts USING fts5(search_text,content='amendments',tokenize='unicode61 remove_diacritics 2');
        INSERT INTO amendments_fts(amendments_fts) VALUES ('rebuild');`);
    } finally {
      db.close();
    }
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true });
  });
}

function status(db: ReturnType<Awaited<ReturnType<typeof sqliteOpener>>>, stale: boolean) {
  db.prepare(`INSERT INTO source_status
    (source_id, revision, last_modified, last_error, dataset_url, producer, rows, skipped)
    VALUES ('sn-dosleg','v1','2025-02-10',?,'https://data.senat.fr/dosleg/','Sénat','{"votes":1}','{"invalid_id":2}')`).run(
    stale ? 'HTTP 502' : null,
  );
}
