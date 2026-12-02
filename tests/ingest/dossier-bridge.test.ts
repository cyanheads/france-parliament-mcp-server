/**
 * @fileoverview Cross-chamber dossier bridging from published Sénat url_an references.
 * @module tests/ingest/dossier-bridge
 */
import { expect, it } from 'vitest';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import {
  amendmentColumns,
  finalizeGeneration,
  initializeSchema,
} from '../../src/services/parliament/schema.js';

it('bridges a Sénat url_an reference whose slug differs in case from the stored Assemblée slug', async () => {
  const open = await sqliteOpener();
  const db = open(':memory:', false);
  try {
    db.exec(
      `CREATE TABLE amendments (${Object.entries(amendmentColumns)
        .map(([column, type]) => `"${column}" ${type}`)
        .join(',')})`,
    );
    initializeSchema(db);
    db.exec(`INSERT INTO dossiers(source_id,revision,chamber,id,slug,legislature) VALUES
      ('an-dossiers','r1','assemblee','DLR5L17N42','protection_forets','17');
      INSERT INTO dossiers(source_id,revision,chamber,id,assembly_hint) VALUES
      ('sn-dosleg','r1','senat','ppl25-042','https://www.assemblee-nationale.fr/dyn/17/dossiers/Protection_Forets');`);
    finalizeGeneration(db);
    expect(db.prepare('SELECT an_id,sn_id,link_source FROM dossier_bridge').all()).toEqual([
      { an_id: 'DLR5L17N42', sn_id: 'ppl25-042', link_source: 'url_an' },
    ]);
  } finally {
    db.close();
  }
});
