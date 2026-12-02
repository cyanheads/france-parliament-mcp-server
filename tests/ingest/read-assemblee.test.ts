/** @fileoverview Exercise Assemblée JSON batching through a real archive reader. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readAssemblee } from '../../src/services/assemblee/read-assemblee.js';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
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
