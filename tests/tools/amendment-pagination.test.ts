/** @fileoverview Deep amendment pages read full text only after selecting the requested rows. */
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { amendmentColumns } from '../../src/services/parliament/schema.js';
import { toolSnapshot } from '../helpers/tool-snapshot.js';

toolSnapshot();

it('reads the text of the last amendment without evaluating the skipped payloads', async () => {
  const db = (await sqliteOpener())(join(mirrorDataDir(), 'generations', 'test.sqlite'), false);
  try {
    db.exec(`ALTER TABLE amendments RENAME TO archived;
      INSERT INTO archived(key,id,chamber,filing_date,dispositif) VALUES('last','senat:amd:1','senat','1900-01-01','Texte final');
      CREATE VIEW amendments AS SELECT rowid AS rowid,${Object.keys(amendmentColumns)
        .map((name) =>
          name === 'dispositif'
            ? "CASE WHEN id='senat:amd:1' THEN dispositif ELSE json('off-page payload accessed') END AS dispositif"
            : name,
        )
        .join(',')} FROM archived`);
    const total = db.prepare<{ n: number }>('SELECT count(*) AS n FROM amendments').get()?.n;
    if (!total) throw new Error('Expected a populated fixture.');
    const result = await runToolContract(searchAmendmentsTool, {
      offset: total - 1,
      limit: 2,
      include_text: true,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 'senat:amd:1', dispositif: 'Texte final' }],
      next_offset: null,
    });
    expect(result.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Texte final'),
    });
  } finally {
    db.close();
  }
});
