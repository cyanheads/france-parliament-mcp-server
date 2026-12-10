/** @fileoverview Contract tests for live detail deadlines and snapshot consistency. */
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { mirrorDataDir, sqliteOpener } from '../../src/services/mirror/catalog.js';
import { amendmentHtml, toolSnapshot } from '../helpers/tool-snapshot.js';

const liveId = 'AMANR5L17PO10B100N8';
const slowId = 'AMANR5L17PO10B100N9';
const nextId = 'AMANR5L17PO10B100N10';
const url = (id: string) => `https://www.assemblee-nationale.fr/dyn/opendata/${id}.json`;

function publishedAmendment(id: string) {
  return Response.json({
    amendement: {
      uid: id,
      texteLegislatifRef: 'PRJLANR5L17B0100',
      signataires: {
        auteur: { acteurRef: 'PA10', groupePolitiqueRef: 'PO10' },
        cosignataires: { acteurRef: ['PA11'] },
      },
      corps: { contenuAuteur: { dispositif: amendmentHtml } },
    },
  });
}

async function expectDetail(ids: string[], expected: object) {
  const result = await runToolContract(getAmendmentTool, { ids });
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected a text content block.');
  const json = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/.exec(block.text)?.[2];
  if (!json) throw new Error('Expected fenced JSON.');
  expect(JSON.parse(json)).toMatchObject(expected);
}

describe('live amendment detail', () => {
  toolSnapshot();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('recognizes the published Tombé outcome from standalone Assemblée JSON', async () => {
    const id = 'AMANR5L17PO59048B2247P0D1N000549';
    const http = createFetchMock([
      {
        match: url(id),
        respond: () => Response.json({ uid: id, cycleDeVie: { sort: 'Tombé' } }),
      },
    ]);
    http.install();
    try {
      await expectDetail([id], {
        items: [expect.objectContaining({ id, fate: 'fell', raw_fate: 'Tombé' })],
        not_found: [],
        failures: [],
      });
      expect(http.calls.map(({ request }) => request.url)).toEqual([url(id)]);
    } finally {
      http.restore();
    }
  });

  it('retains an existing Assemblée treatment classification when the published sort is Tombé', async () => {
    const http = createFetchMock([
      {
        match: url(liveId),
        respond: () =>
          Response.json({
            uid: liveId,
            cycleDeVie: {
              sort: 'Tombé',
              etatDesTraitements: { etat: { code: 'IR', libelle: 'Irrecevable' } },
            },
          }),
      },
    ]);
    http.install();
    try {
      await expectDetail([liveId], {
        items: [expect.objectContaining({ id: liveId, fate: 'inadmissible', raw_fate: 'Tombé' })],
      });
    } finally {
      http.restore();
    }
  });

  it('decodes the latest live Assemblée text without changing the source markup', async () => {
    const http = createFetchMock([
      {
        match: url(liveId),
        respond: () =>
          Response.json({
            uid: liveId,
            corps: {
              contenuAuteur: {
                dispositif:
                  '<p style="text-align: justify;">la premi&#x00E8;re phrase de l&#x2019;alin&#x00E9;a&nbsp;2</p>',
              },
            },
          }),
      },
    ]);
    http.install();
    try {
      await expectDetail([liveId], {
        items: [
          {
            id: liveId,
            dispositif: '<p style="text-align: justify;">la première phrase de l’alinéa\u00a02</p>',
            expose: null,
          },
        ],
      });
    } finally {
      http.restore();
    }
  });

  it('decodes nested structured credit text while retaining valid JSON and XML attributes', async () => {
    const source = {
      '@qualifier': 'd&#233;tail',
      programme: { tab: [{ cell: '<p>Cr&#233;dit&#9;public</p>' }, { cell: null }] },
    };
    const http = createFetchMock([
      {
        match: url(liveId),
        respond: () =>
          Response.json({
            uid: liveId,
            corps: { contenuAuteur: { dispositifAmdtCreditPLF: source } },
          }),
      },
    ]);
    http.install();
    try {
      await expectDetail([liveId], {
        items: [
          {
            id: liveId,
            dispositif: JSON.stringify({
              '@qualifier': 'd&#233;tail',
              programme: { tab: [{ cell: '<p>Crédit\tpublic</p>' }, { cell: null }] },
            }),
          },
        ],
      });
    } finally {
      http.restore();
    }
  });

  it('resolves all rows, joins and credits from the generation promoted during the fetch', async () => {
    const open = await sqliteOpener();
    const dir = mirrorDataDir();
    const nextPath = join(dir, 'generations', 'next.sqlite');
    copyFileSync(join(dir, 'generations', 'test.sqlite'), nextPath);
    const next = open(nextPath, false);
    try {
      next.exec(`UPDATE amendments SET number='I-8' WHERE id='senat:amd:7';
        UPDATE members SET name='Camille Nouvelle' WHERE id='PA10';
        UPDATE texts SET dossier_id='DLR5L17N11' WHERE id='PRJLANR5L17B0100';
        UPDATE source_status SET last_modified='2025-02-12';
        INSERT INTO organs(source_id,revision,chamber,id,kind,detail)
          VALUES ('an-amo20','v2','assemblee','PO10','GP','{"libelleAbrev":{"#text":" NOU "}}');`);
    } finally {
      next.close();
    }
    const http = createFetchMock([
      {
        match: url(liveId),
        respond: () => {
          const catalog = open(join(dir, 'catalog.sqlite'), false);
          try {
            catalog.exec("UPDATE active SET generation='next' WHERE id=1");
          } finally {
            catalog.close();
          }
          return publishedAmendment(liveId);
        },
      },
    ]);
    http.install();
    try {
      await expectDetail(['senat:amd:7', liveId], {
        items: [
          expect.objectContaining({ id: 'senat:amd:7', number: 'I-8' }),
          expect.objectContaining({
            id: liveId,
            author: 'Camille Nouvelle',
            dossier_id: 'DLR5L17N11',
            group_code: 'NOU',
            signers: [
              expect.objectContaining({ member_id: 'PA10', group_code: 'NOU' }),
              expect.objectContaining({ member_id: 'PA11', name: 'Zélie Exemple' }),
            ],
          }),
        ],
        sources: [expect.objectContaining({ last_updated: '2025-02-12' })],
      });
    } finally {
      http.restore();
    }
  });

  it('reports an oversized live record as unavailable and preserves snapshot results', async () => {
    const http = createFetchMock([
      {
        match: url(liveId),
        respond: () =>
          Response.json({ amendement: { uid: liveId, text: 'é'.repeat(4 * 1024 ** 2) } }),
      },
    ]);
    http.install();
    try {
      await expectDetail(['senat:amd:7', liveId], {
        items: [expect.objectContaining({ id: 'senat:amd:7' })],
        not_found: [],
        failures: [{ id: liveId, reason: 'live_amendment_unavailable' }],
      });
      expect(http.calls.map(({ request }) => request.url)).toEqual([url(liveId)]);
    } finally {
      http.restore();
    }
  });

  it.each(['item', 'batch'])(
    'reports the %s deadline without dropping successes',
    async (scope) => {
      const expiration = new DOMException('Simulated deadline', 'TimeoutError');
      const deadline = new AbortController();
      let item = 0;
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        if (
          (scope === 'item' && ms === 4_000 && ++item === 2) ||
          (scope === 'batch' && ms === 15_000)
        )
          return deadline.signal;
        return new AbortController().signal;
      });
      const advanceClock = () => vi.setSystemTime(Date.now() + 1_000);
      const http = createFetchMock([
        {
          match: url(liveId),
          respond: () => {
            advanceClock();
            return publishedAmendment(liveId);
          },
        },
        {
          match: url(slowId),
          respond: (request) => {
            advanceClock();
            deadline.abort(expiration);
            request.signal.throwIfAborted();
            return new Response(null, { status: 404 });
          },
        },
        { match: url(nextId), respond: () => publishedAmendment(nextId) },
      ]);
      http.install();
      try {
        await expectDetail([liveId, slowId, nextId], {
          items: (scope === 'item' ? [liveId, nextId] : [liveId]).map((id) =>
            expect.objectContaining({ id }),
          ),
          not_found: [],
          failures: (scope === 'item' ? [slowId] : [slowId, nextId]).map((id) => ({
            id,
            reason: 'live_amendment_unavailable',
          })),
        });
        expect(http.calls.map(({ request }) => request.url)).toEqual(
          (scope === 'item' ? [liveId, slowId, nextId] : [liveId, slowId]).map(url),
        );
      } finally {
        http.restore();
      }
    },
  );
});
