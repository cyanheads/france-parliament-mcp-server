/** @fileoverview Check the Sénat roster reader's decoded size boundary. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import { readOdsen } from '../../src/services/senat/read-odsen.js';

it('rejects an oversized roster before parsing the JSON', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-odsen-size-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'ODSEN_GENERAL.json');
    await writeFile(path, ' '.repeat(64 * 1024 ** 2 + 1));
    const records = readOdsen({
      sourceId: 'sn-general',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    });
    await expect(records.next()).rejects.toThrow('exceeds 67108864 bytes');
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('names the committee roster field that is missing a membership ID', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-odsen-coms-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'ODSEN_COMS.json');
    await writeFile(
      path,
      JSON.stringify({
        results: [
          {
            Matricule: '12345A',
            Type_commission: 'Commission permanente',
            Nom_commission: 'Commission des finances',
          },
        ],
      }),
    );
    const records = readOdsen({
      sourceId: 'sn-coms',
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    });
    await expect(records.next()).rejects.toThrow('Missing required ODSEN field Id_d_appartenance.');
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
