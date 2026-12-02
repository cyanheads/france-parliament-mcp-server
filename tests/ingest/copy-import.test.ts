/** @fileoverview Exercise streaming COPY staging beyond the write batch and validate archive corruption. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sqliteOpener } from '../../src/services/mirror/catalog.js';
import { importCopy } from '../../src/services/senat/copy-import.js';
import { archive } from './archive-fixture.js';

it('bounds decoded COPY lines even inside a block the importer skips', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-copy-line-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'copy.zip');
    const sql = [
      "SET client_encoding = 'UTF8';",
      'COPY unrelated (value) FROM stdin;',
      'é'.repeat(4 * 1024 ** 2 + 1),
      '\\.',
    ].join('\n');
    await writeFile(path, archive({ 'fixture.sql': sql }, true));
    await expect(
      importCopy(
        {
          sourceId: 'sn-dosleg',
          revision: 'fixture',
          path,
          db,
          signal: new AbortController().signal,
          skip() {},
        },
        'fixture.sql',
        'UTF8',
        new Set(),
        [],
      ),
    ).rejects.toThrow('exceeds 8388608 bytes');
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('imports the final COPY batch, preserving exact NULL, escapes and non-fixed padding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frparl-copy-'));
  const db = (await sqliteOpener())(':memory:', false);
  try {
    const path = join(dir, 'copy.zip');
    const sql = [
      "SET client_encoding = 'UTF8';",
      'CREATE TABLE fixture (',
      '  id character(8),',
      '  value text',
      ');',
      'COPY fixture (id, value) FROM stdin;',
      ...Array.from({ length: 2047 }, (_, index) => `${index}\t\\N`),
      'alpha   \t\\\\N  ',
      'beta    \t\\xC3\\xA9\\ttexte\\n',
      '\\.',
    ].join('\n');
    const input = {
      sourceId: 'sn-dosleg' as const,
      revision: 'fixture',
      path,
      db,
      signal: new AbortController().signal,
      skip() {},
    };
    await writeFile(path, archive({ 'fixture.sql': sql, 'extra.txt': 'verification entry' }, true));
    const created: string[] = [];
    await importCopy(input, 'fixture.sql', 'UTF8', new Set(['fixture']), created);
    expect(db.prepare('SELECT count(*) AS count FROM sn_fixture').get()).toEqual({ count: 2049 });
    expect(
      db
        .prepare('SELECT id,value FROM sn_fixture WHERE rowid IN (2047,2048,2049) ORDER BY rowid')
        .all(),
    ).toEqual([
      { id: '2046', value: null },
      { id: 'alpha', value: '\\N  ' },
      { id: 'beta', value: 'é\ttexte\n' },
    ]);
    expect(created).toEqual(['sn_fixture']);
    db.exec('DROP TABLE sn_fixture');

    const corrupt = archive({ 'fixture.sql': sql, 'extra.txt': 'verification entry' });
    corrupt[corrupt.indexOf('verification entry')] = 0x21;
    await writeFile(path, corrupt);
    await expect(
      importCopy(input, 'fixture.sql', 'UTF8', new Set(['fixture']), []),
    ).rejects.toThrow('Archive entry checksum mismatch');
    db.exec('DROP TABLE sn_fixture');

    await writeFile(path, archive({ 'fixture.sql': sql.slice(0, -2) }));
    await expect(
      importCopy(input, 'fixture.sql', 'UTF8', new Set(['fixture']), []),
    ).rejects.toThrow('Unterminated Sénat dump block');
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
