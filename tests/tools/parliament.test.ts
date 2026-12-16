/**
 * @fileoverview MCP contracts over a published parliamentary SQLite generation.
 * @module tests/tools/parliament.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getAmendmentTool } from '../../src/mcp-server/tools/definitions/get-amendment.tool.js';
import { getDossierTool } from '../../src/mcp-server/tools/definitions/get-dossier.tool.js';
import { getMemberTool } from '../../src/mcp-server/tools/definitions/get-member.tool.js';
import { getVoteTool } from '../../src/mcp-server/tools/definitions/get-vote.tool.js';
import { listReferenceTool } from '../../src/mcp-server/tools/definitions/list-reference.tool.js';
import { searchAmendmentsTool } from '../../src/mcp-server/tools/definitions/search-amendments.tool.js';
import { searchDossiersTool } from '../../src/mcp-server/tools/definitions/search-dossiers.tool.js';
import { searchMembersTool } from '../../src/mcp-server/tools/definitions/search-members.tool.js';
import { searchVotesTool } from '../../src/mcp-server/tools/definitions/search-votes.tool.js';
import { amendmentId } from '../../src/services/parliament/identifiers.js';
import {
  amendmentHtml,
  dossierUrl,
  editToolSnapshot,
  memberUrl,
  toolSnapshot,
  voteUrl,
} from '../helpers/tool-snapshot.js';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

function readSuccess(result: ToolResult, expected: object) {
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
  expect(result.structuredContent).toMatchObject(expected);
  const first = result.content[0];
  expect(first?.type).toBe('text');
  if (first?.type !== 'text') throw new Error('Expected a text content block.');
  const fenced = /^(`{3,})json\n([\s\S]*?)\n\1(?:\n|$)/.exec(first.text);
  if (!fenced?.[2]) throw new Error('Expected a fenced JSON record.');
  const rendered: unknown = JSON.parse(fenced[2]);
  const structured: Record<string, unknown> = Object.fromEntries(
    Object.entries(result.structuredContent ?? {}),
  );
  const { effective_limit, notice, notices, selectors, ...domain } = structured;
  const voteOffset = Object.hasOwn(domain, 'vote') ? domain.next_offset : undefined;
  if (Object.hasOwn(domain, 'vote')) delete domain.next_offset;
  expect(rendered).toEqual(domain);
  const trailer = result.content
    .slice(1)
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
  if (effective_limit !== undefined) expect(trailer).toContain(String(effective_limit));
  if (notices !== undefined) expect(trailer).toContain(JSON.stringify(notices));
  if (selectors !== undefined) expect(trailer).toContain(JSON.stringify(selectors));
  if (notice !== undefined) expect(trailer).toContain(String(notice));
  if (voteOffset !== undefined) expect(trailer).toContain(`**next_offset:** ${voteOffset}`);
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

function readError(result: ToolResult, code: number, message: string, reason?: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, ...(reason && { data: { reason } }) },
  });
  const text = result.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
  expect(text).toContain(message);
  return text;
}

function dossierKeys(result: ToolResult) {
  const dossier: unknown = Reflect.get(result.structuredContent ?? {}, 'dossier');
  if (typeof dossier !== 'object' || dossier === null) throw new Error('Expected a dossier.');
  return Object.keys(dossier).sort();
}

describe('published mirror', () => {
  toolSnapshot();

  it('preserves repeated amendment IDs in caller order and rejects an entirely malformed request', async () => {
    readSuccess(await runToolContract(getAmendmentTool, { ids: ['SENAT:AMD:7', 'senat:amd:7'] }), {
      items: [{ id: 'senat:amd:7' }, { id: 'senat:amd:7' }],
      not_found: [],
    });
    const error = await runToolContract(getAmendmentTool, { ids: Array(11).fill('bogus') });
    readError(error, JsonRpcErrorCode.ValidationError, 'topic identifiers', 'invalid_selector');
  });

  it('keeps malformed strings separate and reaches a valid amendment beyond the first window', async () => {
    const invalidEntry = { id: 'bogus', reason: expect.stringContaining('AMANR') };
    readSuccess(
      await runToolContract(getAmendmentTool, { ids: ['bogus', 'SENAT:AMD:7', ' ', 'bogus'] }),
      {
        items: [{ id: 'senat:amd:7' }],
        invalid: [
          invalidEntry,
          { id: '', reason: expect.stringContaining('senat:amd:') },
          invalidEntry,
        ],
        not_found: [],
        failures: [],
        continuation: null,
      },
    );
    readSuccess(
      await runToolContract(getAmendmentTool, { ids: [...Array(10).fill('bogus'), 'senat:amd:7'] }),
      {
        items: [],
        invalid: Array(10).fill(invalidEntry),
        remaining_ids: ['senat:amd:7'],
        continuation: { tool: 'frparl_get_amendment', args: { ids: ['senat:amd:7'] } },
      },
    );
  });

  it('gives selector-specific recovery in structured errors and rendered text', async () => {
    for (const [result, hint] of [
      [await runToolContract(searchVotesTool, { position: 'pour' }), 'Supply member_id'],
      [
        await runToolContract(getVoteTool, { session: '2026' }),
        'supply both Sénat session and number',
      ],
      [
        await runToolContract(searchDossiersTool, {
          from_date: '2026-12-02',
          to_date: '2025-12-02',
        }),
        'earliest',
      ],
      [await runToolContract(searchMembersTool, { query: '!!!' }), 'searchable French name'],
      [await runToolContract(getMemberTool, { id: 'bogus' }), 'topic identifiers'],
      [await runToolContract(searchAmendmentsTool, { text_id: '?' }), 'topic identifiers'],
    ] as const) {
      readError(result, JsonRpcErrorCode.ValidationError, hint, 'invalid_selector');
      expect(result.structuredContent).toHaveProperty(
        'error.data.recovery.hint',
        expect.stringContaining(hint),
      );
    }
  });

  it('searches members with folded terms, cross-chamber identity and committee filters', async () => {
    const result = await runToolContract(searchMembersTool, {
      query: '  EMILE anais  ',
      group: 'ecologie',
      department: '69',
      committee: 'DEVELOPPEMENT durable',
      limit: 110,
    });
    const text = readSuccess(result, {
      items: [expect.objectContaining({ id: 'PA10', other_id: '12345A', name: 'Émile Anaïs' })],
      total: 1,
      next_offset: null,
      effective_limit: 100,
      selectors: { query: 'EMILE anais' },
    });
    expect(text).toContain('Requested limit 110 was reduced to 100.');
  });

  it('orders folded member names within status, pages, and distinguishes empty selectors and results', async () => {
    readSuccess(await runToolContract(searchMembersTool, { query: '', limit: 1 }), {
      items: [expect.objectContaining({ id: 'PA10' })],
      total: 3,
      next_offset: 1,
    });
    readSuccess(await runToolContract(searchMembersTool, { limit: 1, offset: 1 }), {
      items: [expect.objectContaining({ id: 'PA11' })],
      total: 3,
      next_offset: 2,
    });
    expect(
      readSuccess(await runToolContract(searchMembersTool, { offset: 3 }), {
        items: [],
        total: 3,
        next_offset: null,
      }),
    ).toContain('The offset is past the last match.');
    expect(
      readSuccess(await runToolContract(searchMembersTool, { query: 'Introuvable' }), {
        items: [],
        total: 0,
        next_offset: null,
      }),
    ).toContain('Try dropping status or committee.');
    readError(
      await runToolContract(searchMembersTool, { offset: -1 }),
      JsonRpcErrorCode.InvalidParams,
      'offset',
    );
  });

  it('resolves a senator profile into two identities, past mandates and vote counts', async () => {
    const text = readSuccess(await runToolContract(getMemberTool, { id: memberUrl }), {
      found: true,
      member: {
        id: '12345A',
        identities: [
          expect.objectContaining({ id: '12345A', profession: 'Enseignant' }),
          expect.objectContaining({ id: 'PA10', birth: { city: 'Lyon' } }),
        ],
        mandates: [
          expect.objectContaining({ mandate_id: 'MA9' }),
          expect.objectContaining({ cause: 'Élection' }),
        ],
        memberships: [expect.objectContaining({ role: 'Président' })],
        recorded_positions: [
          { chamber: 'assemblee', positions: 1 },
          { chamber: 'senat', positions: 1 },
        ],
      },
    });
    expect(text).toContain(`](<${memberUrl}>)`);
    expect(
      readSuccess(await runToolContract(getMemberTool, { id: 'PA999' }), {
        found: false,
        member: null,
      }),
    ).toContain('frparl_search_members');
    readError(
      await runToolContract(getMemberTool, { id: 'Émile' }),
      JsonRpcErrorCode.ValidationError,
      'topic identifiers',
      'invalid_selector',
    );
  });

  it('projects selected member sections across linked chamber identities', async () => {
    const result = await runToolContract(getMemberTool, {
      id: memberUrl,
      sections: ['memberships', 'memberships', 'recorded_positions'],
    });
    readSuccess(result, {
      found: true,
      notice: null,
      sources: [expect.objectContaining({ producer: 'Sénat' })],
      refresh_warnings: [expect.stringContaining('HTTP 502')],
    });
    expect(result.structuredContent).toHaveProperty('member', {
      id: '12345A',
      memberships: [expect.objectContaining({ member_id: 'PA10', role: 'Président' })],
      recorded_positions: [
        { chamber: 'assemblee', positions: 1 },
        { chamber: 'senat', positions: 1 },
      ],
    });
  });

  it('checks member existence for empty selections and preserves empty requested sections', async () => {
    const minimal = await runToolContract(getMemberTool, { id: memberUrl, sections: [] });
    readSuccess(minimal, { found: true });
    expect(minimal.structuredContent).toHaveProperty('member', { id: '12345A' });
    const empty = await runToolContract(getMemberTool, { id: 'PA11', sections: ['mandates'] });
    readSuccess(empty, { found: true });
    expect(empty.structuredContent).toHaveProperty('member', { id: 'PA11', mandates: [] });
    const missing = await runToolContract(getMemberTool, { id: 'PA999', sections: [] });
    expect(readSuccess(missing, { found: false, member: null })).toContain('frparl_search_members');
    const unknownSelection: Record<string, unknown> = { sections: ['groups'] };
    readError(
      await runToolContract(getMemberTool, { id: memberUrl, ...unknownSelection }),
      JsonRpcErrorCode.InvalidParams,
      'sections',
      'invalid_arguments',
    );
  });

  it('rejects member and roll-call URLs from the wrong host or path', async () => {
    for (const id of [
      'https://assemblee-nationale.fr.example.org/dyn/deputes/PA10',
      'https://www.senat.fr/dyn/deputes/PA10',
      'https://www.assemblee-nationale.fr/dyn/deputes/PA10/bio',
    ]) {
      readError(
        await runToolContract(getMemberTool, { id }),
        JsonRpcErrorCode.ValidationError,
        'topic identifiers',
        'invalid_selector',
      );
    }
    for (const id of [
      'https://www.senat.fr/dyn/17/scrutins/25',
      'https://www.assemblee-nationale.fr/dyn/17/scrutins/tous',
    ]) {
      readError(
        await runToolContract(getVoteTool, { id }),
        JsonRpcErrorCode.ValidationError,
        'topic identifiers',
        'invalid_selector',
      );
    }
  });

  it('resolves official Assemblée URLs in member, roll-call and cosigner lookups', async () => {
    const profile = 'https://www.assemblee-nationale.fr/dyn/deputes/PA10';
    const rollCall = 'https://www.assemblee-nationale.fr/dyn/17/scrutins/25';
    readSuccess(await runToolContract(getMemberTool, { id: profile }), {
      found: true,
      member: { id: 'PA10' },
    });
    readSuccess(await runToolContract(getVoteTool, { id: rollCall }), {
      found: true,
      vote: { id: 'VTANR5L17V25' },
    });
    readSuccess(
      await runToolContract(searchVotesTool, { member_id: profile, chamber: 'assemblee' }),
      {
        items: [expect.objectContaining({ id: 'VTANR5L17V25', member_id: 'PA10' })],
        total: 1,
      },
    );
    readSuccess(await runToolContract(searchAmendmentsTool, { author_id: profile }), {
      items: [expect.objectContaining({ id: 'senat:amd:7' })],
      total: 1,
    });
    readSuccess(
      await runToolContract(getVoteTool, {
        id: 'https://www.assemblee-nationale.fr/dyn/16/scrutins/25',
      }),
      { found: false, vote: null },
    );
  });

  it('accepts the official historical Sénat profile path as an identifier', async () => {
    expect(
      readSuccess(
        await runToolContract(getMemberTool, {
          id: 'https://www.senat.fr/senateur-3eme-republique/clerel_de_tocqueville_hippolyte1539r3.html',
        }),
        { found: false, member: null },
      ),
    ).toContain('frparl_search_members');
  });

  it('matches the Sénat title of a merged dossier and uses the later chamber date and JO', async () => {
    readSuccess(
      await runToolContract(searchDossiersTool, {
        query: 'preservation forestiere',
        state: 'promulgated',
        procedure: 'PJL',
        from_date: '2025-02-06',
        to_date: '2025-02-06',
        limit: 150,
      }),
      {
        items: [
          expect.objectContaining({
            id: 'DLR5L17N10',
            senat_id: 'pjl24-100',
            last_date: '2025-02-06',
            last_stage: 'Promulgation',
            jo_number: '31',
            link_source: 'senatChemin',
          }),
        ],
        total: 1,
        next_offset: null,
        effective_limit: 100,
      },
    );
    readError(
      await runToolContract(searchDossiersTool, { from_date: '2025-02-07', to_date: '2025-02-06' }),
      JsonRpcErrorCode.ValidationError,
      'from_date must be on or before',
      'invalid_selector',
    );
  });

  it('returns merged dossier history and a callable continuation after the first 25 votes', async () => {
    const result = await runToolContract(getDossierTool, { id: dossierUrl });
    const text = readSuccess(result, {
      found: true,
      dossier: {
        id: 'pjl24-100',
        link_source: 'senatChemin',
        vote_total: 26,
        timeline: [
          expect.objectContaining({ event_id: 'E1' }),
          expect.objectContaining({ event_id: 'E2', parent_id: 'E1' }),
        ],
        event_texts: [expect.objectContaining({ event_id: 'E1', text_id: 'PRJLANR5L17B0100' })],
        vote_continuation: {
          tool: 'frparl_search_votes',
          args: { dossier_id: 'pjl24-100', offset: 25 },
        },
      },
    });
    expect(result.structuredContent).toHaveProperty('dossier.votes.length', 25);
    expect(dossierKeys(result)).toEqual([
      'dossiers',
      'event_texts',
      'id',
      'link_source',
      'texts',
      'timeline',
      'vote_continuation',
      'vote_total',
      'votes',
    ]);
    expect(result.structuredContent).toMatchObject({
      coverage: [],
      sources: [
        {
          producer: 'Sénat',
          dataset_url: 'https://data.senat.fr/dosleg/',
          last_updated: '2025-02-10',
        },
      ],
      refresh_warnings: [expect.stringContaining('HTTP 502')],
      notice: null,
    });
    expect(text).toContain(`](<${dossierUrl}>)`);
    readSuccess(await runToolContract(searchVotesTool, { dossier_id: 'pjl24-100', offset: 25 }), {
      items: [expect.objectContaining({ id: 'VTANR5L17V1' })],
      total: 26,
      next_offset: null,
    });
    expect(
      readSuccess(await runToolContract(getDossierTool, { id: 'pjl24-999' }), {
        found: false,
        dossier: null,
      }),
    ).toContain('frparl_search_dossiers');
    readError(
      await runToolContract(getDossierTool, { id: '' }),
      JsonRpcErrorCode.InvalidParams,
      'id',
    );
  });

  it('returns only selected dossier sections while preserving provenance and vote continuation', async () => {
    const result = await runToolContract(getDossierTool, {
      id: dossierUrl,
      sections: ['dossiers', 'votes', 'votes'],
    });
    const text = readSuccess(result, {
      found: true,
      dossier: {
        id: 'pjl24-100',
        link_source: 'senatChemin',
        dossiers: [
          expect.objectContaining({ id: 'DLR5L17N10' }),
          expect.objectContaining({ id: 'pjl24-100' }),
        ],
        vote_total: 26,
        vote_continuation: {
          tool: 'frparl_search_votes',
          args: { dossier_id: 'pjl24-100', offset: 25 },
        },
      },
      coverage: [],
      sources: [expect.objectContaining({ producer: 'Sénat' })],
      notice: null,
      refresh_warnings: [expect.stringContaining('HTTP 502')],
    });
    expect(result.structuredContent).toHaveProperty('dossier.votes.length', 25);
    expect(dossierKeys(result)).toEqual([
      'dossiers',
      'id',
      'link_source',
      'vote_continuation',
      'vote_total',
      'votes',
    ]);
    expect(text).toContain(`](<${dossierUrl}>)`);
    expect(text).not.toContain('PRJLANR5L17B0100');
  });

  it('returns a minimal dossier, preserves unknown IDs, and validates section names', async () => {
    const identity = await runToolContract(getDossierTool, { id: dossierUrl, sections: [] });
    const text = readSuccess(identity, { found: true });
    expect(identity.structuredContent).toHaveProperty('dossier', {
      id: 'pjl24-100',
      link_source: 'senatChemin',
    });
    expect(text).not.toContain(dossierUrl);
    const missing = await runToolContract(getDossierTool, { id: 'pjl24-999', sections: [] });
    expect(readSuccess(missing, { found: false, dossier: null })).toContain(
      'frparl_search_dossiers',
    );
    const invalidSections: Record<string, unknown> = { sections: ['future'] };
    readError(
      await runToolContract(getDossierTool, { id: dossierUrl, ...invalidSections }),
      JsonRpcErrorCode.InvalidParams,
      'sections',
      'invalid_arguments',
    );
    readError(
      await runToolContract(getDossierTool, { id: 'DLRbogus', sections: [] }),
      JsonRpcErrorCode.ValidationError,
      'topic identifiers',
      'invalid_selector',
    );
  });

  it('filters a bridged member vote by actual group disagreement and offers stale-data provenance', async () => {
    const text = readSuccess(
      await runToolContract(searchVotesTool, {
        dossier_id: 'DLR5L17N10',
        member_id: 'PA10',
        position: 'pour',
        against_group: true,
        query: 'forets',
        amendment_number: 'i-7',
        limit: 150,
      }),
      {
        items: [
          expect.objectContaining({
            id: 'scr2024-7',
            dossier_id: 'pjl24-100',
            dossier_ids: ['pjl24-100'],
            member_id: '12345A',
            position: 'pour',
            group_majority: 'contre',
            majority_provenance: 'derived',
            delegation: 1,
            tallies: { pour: 1, contre: 2 },
          }),
        ],
        total: 1,
        next_offset: null,
        effective_limit: 100,
        sources: [expect.objectContaining({ last_updated: '2025-02-10' })],
        refresh_warnings: [expect.stringContaining('sn-dosleg')],
      },
    );
    expect(text).toContain('Serving the last verified snapshot');
    expect(text).toContain(`](<${voteUrl}>)`);
    readError(
      await runToolContract(searchVotesTool, { against_group: true }),
      JsonRpcErrorCode.ValidationError,
      'Provide member_id',
      'invalid_selector',
    );
    readError(
      await runToolContract(searchVotesTool, { chamber: 'senat', type: 'solennel' }),
      JsonRpcErrorCode.ValidationError,
      'respective chamber',
      'invalid_selector',
    );
  });

  it('pages named vote positions without dropping totals, corrections, groups or related amendments', async () => {
    const first = readSuccess(
      await runToolContract(getVoteTool, {
        session: '2024-2025',
        number: 7,
        positions_limit: 1,
        group: 'ecologie',
      }),
      {
        found: true,
        effective_limit: 1,
        vote: {
          id: 'scr2024-7',
          dossier_id: 'pjl24-100',
          dossier_ids: ['pjl24-100'],
          tallies: { pour: 1, contre: 2 },
          next_offset: 1,
          positions_total: 2,
          positions: [
            expect.objectContaining({ member_id: '12345A', delegation: 1, status: 'délégué' }),
          ],
          groups: [expect.objectContaining({ majority: 'contre', provenance: 'derived' })],
          corrections: [expect.objectContaining({ member_id: '12345A' })],
          amendments: [{ number: 'I-7', amendment_id: 'senat:amd:7' }],
        },
      },
    );
    expect(first).toContain(`](<${voteUrl}>)`);
    expect(
      readSuccess(
        await runToolContract(getVoteTool, { id: voteUrl, offset: 1, positions_limit: 601 }),
        {
          found: true,
          effective_limit: 600,
          vote: {
            next_offset: null,
            positions_total: 2,
            positions: [
              expect.objectContaining({ member_id: '12346A', position: 'contre', name: null }),
            ],
          },
        },
      ),
    ).toContain('maximum is 600');
    readSuccess(await runToolContract(getVoteTool, { id: voteUrl, offset: 2 }), {
      found: true,
      vote: { positions: [], next_offset: null, positions_total: 2 },
    });
    expect(
      readSuccess(await runToolContract(getVoteTool, { id: 'scr2024-99' }), {
        found: false,
        vote: null,
      }),
    ).toContain('frparl_search_votes');
    readError(
      await runToolContract(getVoteTool, { id: voteUrl, session: '2024', number: 7 }),
      JsonRpcErrorCode.ValidationError,
      'Provide either a vote ID',
      'invalid_selector',
    );
  });

  it('searches indexed amendment text and division, matches a bridged cosigner and preserves raw fate', async () => {
    const args = {
      query: 'PROTECTION forets',
      article: 'apres article 4',
      session: '2024-2025',
      text_number: '100',
      author_id: 'PA10',
      dossier_id: 'DLR5L17N10',
      stage: 'seance' as const,
    };
    const summary = await runToolContract(searchAmendmentsTool, args);
    expect(
      readSuccess(summary, {
        items: [
          expect.objectContaining({ id: 'senat:amd:7', fate: null, raw_fate: 'Sort inédit' }),
        ],
        total: 1,
        next_offset: null,
        effective_limit: 25,
      }),
    ).not.toContain('Texte intégral.');
    expect(summary.structuredContent).not.toHaveProperty('items.0.dispositif');
    readSuccess(await runToolContract(searchAmendmentsTool, { ...args, limit: 150 }), {
      effective_limit: 100,
    });
    const full = await runToolContract(searchAmendmentsTool, {
      ...args,
      include_text: true,
      limit: 101,
    });
    expect(
      readSuccess(full, {
        effective_limit: 25,
        items: [
          expect.objectContaining({
            dispositif: amendmentHtml,
            expose: 'Motif des forêts',
          }),
        ],
      }),
    ).toContain(JSON.stringify(amendmentHtml));
    readSuccess(await runToolContract(searchAmendmentsTool, { ...args, include_text: true }), {
      effective_limit: 10,
    });
    readError(
      await runToolContract(searchAmendmentsTool, { session: '2024' }),
      JsonRpcErrorCode.ValidationError,
      'both Sénat session and text_number',
      'invalid_selector',
    );
  });

  it('keeps amendment successes, misses, failures, and overflow distinct in a mixed batch', async () => {
    const liveId = 'AMANR5L17PO10B100N8';
    const missingId = 'AMANR5L17PO10B100N9';
    const failedId = 'AMANR5L17PO10B100N10';
    const url = (id: string) => `https://www.assemblee-nationale.fr/dyn/opendata/${id}.json`;
    const http = createFetchMock();
    vi.useFakeTimers({ toFake: ['Date'] });
    const addRoute = (id: string, response: Response) =>
      http.route({
        match: url(id),
        method: 'GET',
        respond: () => {
          // Advance past the host's pacing interval without a timer or wall-clock wait.
          vi.setSystemTime(Date.now() + 1000);
          return response;
        },
      });
    addRoute(
      liveId,
      Response.json(
        {
          amendement: {
            uid: liveId,
            texteLegislatifRef: 'PRJLANR5L17B0100',
            signataires: { auteur: { acteurRef: 'PA10' } },
            corps: { contenuAuteur: { dispositif: amendmentHtml } },
          },
        },
        { headers: { 'last-modified': 'Tue, 11 Feb 2025 00:00:00 GMT' } },
      ),
    );
    addRoute(missingId, new Response(null, { status: 404 }));
    addRoute(failedId, new Response(null, { status: 403 }));
    http.install();
    try {
      const ids = [
        'senat:amd:7',
        liveId,
        missingId,
        failedId,
        'senat:amd:99',
        'senat:amd:98',
        'senat:amd:97',
        'senat:amd:96',
        'senat:amd:95',
        'no such form',
        'senat:amd:93',
      ];
      const result = await runToolContract(getAmendmentTool, { ids });
      expect(result.structuredContent).toHaveProperty('continuation', {
        tool: 'frparl_get_amendment',
        args: { ids: ['senat:amd:93'] },
      });
      const text = readSuccess(result, {
        items: [
          expect.objectContaining({
            id: 'senat:amd:7',
            dispositif: amendmentHtml,
            signers: [expect.objectContaining({ member_id: '12345A' })],
            relations: [{ kind: 'discussion_commune', related_id: 'senat:amd:8' }],
            votes: [expect.objectContaining({ id: 'scr2024-7', official_url: voteUrl })],
          }),
          expect.objectContaining({
            id: liveId,
            dossier_id: 'DLR5L17N10',
            author: 'Émile Anaïs',
            dispositif: amendmentHtml,
            expose: null,
            source: expect.objectContaining({ dataset_url: url(liveId) }),
          }),
        ],
        not_found: [missingId, ...ids.slice(4, 9)],
        invalid: [{ id: 'no such form', reason: expect.stringContaining('AMANR') }],
        failures: [{ id: failedId, reason: 'live_amendment_unavailable' }],
        remaining_ids: ['senat:amd:93'],
      });
      expect(text).toContain('frparl_search_amendments');
      expect(text).toContain(`](<${url(liveId)}>)`);
      expect(text).toContain('frparl_get_amendment');
      expect(http.calls.map((call) => call.request.url)).toEqual([
        url(liveId),
        url(missingId),
        url(failedId),
      ]);
      readError(
        await runToolContract(getAmendmentTool, { ids: [] }),
        JsonRpcErrorCode.InvalidParams,
        'ids',
      );
    } finally {
      http.restore();
      vi.useRealTimers();
    }
  });

  it('returns cancellation when a live lookup is interrupted and stops the batch', async () => {
    const controller = new AbortController();
    const id = 'AMANR5L17PO10B100N80';
    const http = createFetchMock([
      {
        match: `https://www.assemblee-nationale.fr/dyn/opendata/${id}.json`,
        respond: () => {
          controller.abort(new Error('Caller cancelled the amendment lookup'));
          return new Response(null, { status: 404 });
        },
      },
    ]);
    vi.useFakeTimers({ toFake: ['Date'] });
    // Move past any pacing state left by the earlier synthetic HTTP requests.
    vi.setSystemTime(Date.now() + 60_000);
    http.install();
    try {
      readError(
        await runToolContract(
          getAmendmentTool,
          { ids: [id, 'AMANR5L17PO10B100N81'] },
          { context: { signal: controller.signal } },
        ),
        JsonRpcErrorCode.RequestCancelled,
        'Caller cancelled the amendment lookup',
      );
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
      vi.useRealTimers();
    }
  });

  it('accepts official Assemblée amendment URLs for mirror and live lookups and reports bad or Sénat URLs per item', async () => {
    const mirrorUid = 'AMANR5L17PO838901B3210P1D1N000508';
    await editToolSnapshot((db) => {
      db.exec(`
        INSERT INTO amendments(key,source_id,revision,id,chamber,number,public_text_id,stage,official_url)
        VALUES ('an-508','fixture','v1','${mirrorUid}','assemblee','I-508 (2ème Rect)','PRJLANR5L17B3210','séance',
          'https://www.assemblee-nationale.fr/dyn/17/amendements/${mirrorUid}');
      `);
    });
    // Mirror lookup via official URL matches the bare UID directly without HTTP.
    readSuccess(
      await runToolContract(getAmendmentTool, {
        ids: [
          `https://assemblee-nationale.fr/dyn/17/amendements/${mirrorUid.toLowerCase()}/?q=1#x`,
        ],
      }),
      {
        items: [expect.objectContaining({ id: mirrorUid, number: 'I-508 (2ème Rect)' })],
        not_found: [],
        invalid: [],
        failures: [],
      },
    );

    const uid = 'AMANR5L17PO419610B3561P0D1N000105';
    const liveUrl = `https://www.assemblee-nationale.fr/dyn/opendata/${uid}.json`;
    const http = createFetchMock();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    http.route({
      match: liveUrl,
      method: 'GET',
      respond: () => {
        vi.setSystemTime(Date.now() + 1000);
        return Response.json(
          {
            uid,
            legislature: '17',
            identification: {
              numeroLong: 'CE105',
              numeroOrdreDepot: '105',
              prefixeOrganeExamen: 'CION-ECO',
              numeroRect: '0',
            },
            texteLegislatifRef: 'PRJLANR5L17B3561',
            signataires: { auteur: { typeAuteur: 'Député', acteurRef: 'PA10' } },
            corps: { contenuAuteur: { dispositif: '<p>Texte CE105</p>' } },
          },
          { headers: { 'last-modified': 'Sun, 06 Dec 2026 00:00:00 GMT' } },
        );
      },
    });
    http.install();
    try {
      const validUrls = [
        `https://www.assemblee-nationale.fr/dyn/17/amendements/${uid}`,
        `http://assemblee-nationale.fr/dyn/17/amendements/${uid.toLowerCase()}/?tab=texte#top`,
        `https://WWW.ASSEMBLEE-NATIONALE.FR/DYN/17/AMENDEMENTS/${uid}`,
      ];
      for (const url of validUrls) {
        const result = await runToolContract(getAmendmentTool, { ids: [url] });
        const text = readSuccess(result, {
          items: [expect.objectContaining({ id: uid, number: 'CE105' })],
          not_found: [],
          invalid: [],
          failures: [],
        });
        expect(text).toContain(uid);
      }

      const badUrls = [
        `https://assemblee-nationale.fr.example.org/dyn/17/amendements/${uid}`,
        `ftp://www.assemblee-nationale.fr/dyn/17/amendements/${uid}`,
        `https://user:pass@www.assemblee-nationale.fr/dyn/17/amendements/${uid}`,
        `https://www.assemblee-nationale.fr:8443/dyn/17/amendements/${uid}`,
        `https://www.assemblee-nationale.fr/dyn/17/amendements/${uid}.pdf`,
        'https://www.assemblee-nationale.fr/dyn/17/amendements/2851/CION-SOC/AS2',
        `https://www.assemblee-nationale.fr/dyn/16/amendements/${uid}`,
        'https://www.senat.fr/amendements/2025-2026/814/Amdt_3.html',
        `https://www.senat.fr/dyn/17/amendements/${uid}`,
      ];
      readSuccess(await runToolContract(getAmendmentTool, { ids: ['senat:amd:7', ...badUrls] }), {
        items: [expect.objectContaining({ id: 'senat:amd:7' })],
        invalid: badUrls.map((id) => ({
          id,
          reason: expect.stringContaining('/dyn/<legislature>/amendements/AMANR'),
        })),
        not_found: [],
        failures: [],
      });

      const overflowUrl = `https://www.assemblee-nationale.fr/dyn/17/amendements/${uid}`;
      readSuccess(
        await runToolContract(getAmendmentTool, {
          ids: [...badUrls, 'bogus', overflowUrl],
        }),
        {
          items: [],
          invalid: [...badUrls, 'bogus'].map((id) => ({ id, reason: expect.any(String) })),
          remaining_ids: [overflowUrl],
          continuation: { tool: 'frparl_get_amendment', args: { ids: [overflowUrl] } },
        },
      );

      readError(
        await runToolContract(getAmendmentTool, { ids: badUrls }),
        JsonRpcErrorCode.ValidationError,
        'topic identifiers',
        'invalid_selector',
      );
    } finally {
      http.restore();
      vi.useRealTimers();
    }

    // Linear-time guard on adversarial amendment UIDs and URLs.
    expect(amendmentId(`AMANR5L17PO${'0'.repeat(50_000)}!`)).toBeUndefined();
    expect(amendmentId(`AMANR5L17PO1${'N0'.repeat(25_000)}!`)).toBeUndefined();
    expect(
      amendmentId(
        `https://www.assemblee-nationale.fr/dyn/17/amendements/AMANR5L17PO${'0'.repeat(50_000)}`,
      ),
    ).toBeUndefined();

    readSuccess(await runToolContract(listReferenceTool, { topic: 'identifiers' }), {
      items: expect.arrayContaining([
        {
          entity: 'amendment',
          accepted: expect.stringContaining('/dyn/<legislature>/amendements/AMANR'),
        },
      ]),
    });
  });

  it('returns measured coverage, counted skips, source dates and nested act codes', async () => {
    readSuccess(await runToolContract(listReferenceTool, { topic: 'coverage' }), {
      topic: 'coverage',
      items: expect.arrayContaining([
        {
          chamber: 'senat',
          family: 'votes',
          stage: null,
          first_date: '2025-02-01',
          last_date: '2025-02-01',
          records: 1,
        },
      ]),
      notice: null,
    });
    readSuccess(await runToolContract(listReferenceTool, { topic: 'data_status' }), {
      items: expect.arrayContaining([
        expect.objectContaining({
          source_id: 'sn-dosleg',
          revision: 'v1',
          last_error: 'HTTP 502',
          rows: { votes: 1 },
          skipped: { invalid_id: 2 },
        }),
      ]),
    });
    readSuccess(await runToolContract(listReferenceTool, { topic: 'act_codes' }), {
      items: [{ chamber: 'assemblee', code: 'DEPOT', label: 'Dépôt', parent: { code: 'LECTURE' } }],
    });
    readError(
      await runToolContract(listReferenceTool, { topic: 'invented' as 'coverage' }),
      JsonRpcErrorCode.InvalidParams,
      'topic',
    );
  });

  it('filters code-keyed reference tables by exact codes, reports unknown codes, and rejects non-code topics', async () => {
    await editToolSnapshot((db) => {
      const insertRef = db.prepare(`INSERT INTO reference_values
        (source_id,revision,topic,chamber,code,label,detail)
        VALUES ('fixture','v1',?,?,?,?,?)`);
      insertRef.run(
        'act_codes',
        'assemblee',
        'AN1-DEBATS-DEC',
        'Décision',
        '{"parent_code":"AN1-DEBATS","type":"Decision_Type"}',
      );
      insertRef.run(
        'act_codes',
        'assemblee',
        'CMP-DEC',
        'Décision de la CMP',
        '{"parent_code":"CMP","type":"Decision_Type"}',
      );
      insertRef.run('vote_codes', 'assemblee', 'PAN', 'PAN', null);
      insertRef.run('vote_codes', 'assemblee', 'SPO', 'Scrutin public ordinaire', null);
      insertRef.run('amendment_fates', 'assemblee', 'Tombé', 'Tombé', '{"fate":null}');
      insertRef.run(
        'procedures',
        'assemblee',
        '1',
        'Projet de loi ordinaire',
        '{"procedure":"PJL"}',
      );
      insertRef.run('organ_types', 'assemblee', 'COMPER', 'Commission permanente', null);
      db.prepare(`INSERT INTO organs
        (source_id,revision,chamber,id,label,kind,start_date,end_date,detail)
        VALUES ('fixture','v1','assemblee','PO845401','Socialistes et apparentés','GP','2024-07-01',NULL,'{"libelleAbrev":"SOC"}')`).run();
      db.prepare(`INSERT INTO organs
        (source_id,revision,chamber,id,label,kind,start_date,end_date,detail)
        VALUES ('fixture','v1','assemblee','PO840056','Non inscrits','GP','2024-07-01',NULL,'{"libelleAbrev":"NI"}')`).run();
      db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,group_code,group_name)
        VALUES ('fixture','v1','senat','30001A','Socialiste Sénat','current','SOC','Groupe Socialiste')`).run();
      db.prepare(`INSERT INTO members
        (source_id,revision,chamber,id,name,status,group_code,group_name)
        VALUES ('fixture','v1','senat','30002A','Non Inscrit Sénat','current','NI','Non inscrits')`).run();
    });

    // Exact code lookup with deduping and whitespace trimming.
    readSuccess(
      await runToolContract(listReferenceTool, {
        topic: 'act_codes',
        codes: [' AN1-DEBATS-DEC ', 'CMP-DEC', 'AN1-DEBATS-DEC', '   '],
      }),
      {
        topic: 'act_codes',
        items: [
          {
            chamber: 'assemblee',
            code: 'AN1-DEBATS-DEC',
            label: 'Décision',
            parent_code: 'AN1-DEBATS',
            type: 'Decision_Type',
          },
          {
            chamber: 'assemblee',
            code: 'CMP-DEC',
            label: 'Décision de la CMP',
            parent_code: 'CMP',
            type: 'Decision_Type',
          },
        ],
        unknown_codes: [],
        notice: null,
      },
    );

    // Multi-chamber overlap in groups returns both chambers' rows in canonical order.
    readSuccess(
      await runToolContract(listReferenceTool, { topic: 'groups', codes: ['SOC', 'NI', 'SOC'] }),
      {
        topic: 'groups',
        items: [
          { chamber: 'assemblee', code: 'NI', organ_id: 'PO840056', label: 'Non inscrits' },
          {
            chamber: 'assemblee',
            code: 'SOC',
            organ_id: 'PO845401',
            label: 'Socialistes et apparentés',
          },
          { chamber: 'senat', code: 'NI', label: 'Non inscrits' },
          { chamber: 'senat', code: 'SOC', label: 'Groupe Socialiste' },
        ],
        unknown_codes: [],
        notice: null,
      },
    );

    // Warm enrichments (vote_codes PAN cause label, amendment_fates Tombé -> fell) and remaining code topics work.
    readSuccess(await runToolContract(listReferenceTool, { topic: 'vote_codes', codes: ['PAN'] }), {
      items: [{ chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' }],
      unknown_codes: [],
      notice: null,
    });
    readSuccess(
      await runToolContract(listReferenceTool, { topic: 'amendment_fates', codes: ['Tombé'] }),
      {
        items: [{ chamber: 'assemblee', code: 'Tombé', label: 'Tombé', fate: 'fell' }],
        unknown_codes: [],
        notice: null,
      },
    );
    readSuccess(await runToolContract(listReferenceTool, { topic: 'procedures', codes: ['1'] }), {
      items: [expect.objectContaining({ code: '1', procedure: 'PJL' })],
      unknown_codes: [],
      notice: null,
    });
    readSuccess(
      await runToolContract(listReferenceTool, { topic: 'organ_types', codes: ['COMPER'] }),
      {
        items: [expect.objectContaining({ code: 'COMPER', label: 'Commission permanente' })],
        unknown_codes: [],
        notice: null,
      },
    );

    // Mixed known/unknown codes preserve request order for unknown_codes and emit recovery notice.
    const mixed = await runToolContract(listReferenceTool, {
      topic: 'act_codes',
      codes: ['NOPE_B', 'DEPOT', ' NOPE_A ', 'NOPE_B'],
    });
    expect(
      readSuccess(mixed, {
        topic: 'act_codes',
        items: [
          { chamber: 'assemblee', code: 'DEPOT', label: 'Dépôt', parent: { code: 'LECTURE' } },
        ],
        unknown_codes: ['NOPE_B', 'NOPE_A'],
        notice: expect.stringContaining('frparl_list_reference'),
      }),
    ).toContain('without codes');

    // Exact case-sensitive matching: lowercase does not match uppercase code.
    readSuccess(
      await runToolContract(listReferenceTool, { topic: 'act_codes', codes: ['depot'] }),
      {
        items: [],
        unknown_codes: ['depot'],
        notice: expect.stringContaining('frparl_list_reference'),
      },
    );

    // Omitting codes or passing empty/blank arrays omits unknown_codes and is byte-identical across all 9 topics.
    const allTopics = [
      'identifiers',
      'coverage',
      'data_status',
      'groups',
      'procedures',
      'act_codes',
      'vote_codes',
      'organ_types',
      'amendment_fates',
    ] as const;
    for (const topic of allTopics) {
      const baseline = await runToolContract(listReferenceTool, { topic });
      expect(baseline.isError).toBeFalsy();
      expect(Object.hasOwn(baseline.structuredContent ?? {}, 'unknown_codes')).toBe(false);
      for (const codes of [[], [''], ['  ', '\t']]) {
        const res = await runToolContract(listReferenceTool, { topic, codes });
        expect(res.structuredContent).toEqual(baseline.structuredContent);
        expect(res.content).toEqual(baseline.content);
      }
    }

    // Non-blank codes on non-code topics throw invalid_selector naming all six code-keyed topics.
    for (const topic of ['identifiers', 'coverage', 'data_status'] as const) {
      const err = await runToolContract(listReferenceTool, { topic, codes: ['SOC'] });
      const text = readError(
        err,
        JsonRpcErrorCode.ValidationError,
        'groups, procedures, act_codes, vote_codes, organ_types, amendment_fates',
        'invalid_selector',
      );
      expect(err.structuredContent).toMatchObject({
        error: {
          data: {
            field: 'codes',
            reason: 'invalid_selector',
            recovery: { hint: expect.stringContaining('act_codes') },
          },
        },
      });
      expect(text).toContain('act_codes');
    }
  });

  it('declares the keys reference rows carry and validates their published values on both surfaces', async () => {
    const schema = z.toJSONSchema(listReferenceTool.output, { io: 'output' });
    // Additive only: rows still accept keys the schema does not name.
    expect(schema).toHaveProperty('properties.items.items.additionalProperties', {});
    expect(schema).toMatchObject({
      properties: {
        items: {
          items: {
            properties: {
              source_code: { type: 'string' },
              source_table: { type: 'string' },
              parent_code: { type: ['string', 'null'] },
              type: { type: 'string' },
              procedure: { type: ['string', 'null'] },
              fate: { type: ['string', 'null'] },
              published_at: { type: ['string', 'null'] },
              etag: { type: ['string', 'null'] },
              last_modified: { type: ['string', 'null'] },
              md5: { type: ['string', 'null'] },
              generation: { type: ['string', 'null'] },
            },
          },
        },
      },
    });

    // Row shapes as the import publishes them, including the null outcomes.
    const cases = [
      [
        'act_codes',
        [
          {
            chamber: 'assemblee',
            code: 'AN1',
            label: 'Première lecture',
            parent_code: null,
            type: 'Etape_Type',
          },
          {
            chamber: 'senat',
            code: 'oritxt:1',
            label: 'déposé au Sénat',
            source_code: '1',
            source_table: 'oritxt',
          },
        ],
      ],
      [
        'procedures',
        [
          { chamber: 'assemblee', code: '99', label: 'Procédure non classée', procedure: null },
          {
            chamber: 'senat',
            code: 'typloi:cvn',
            label: 'convention',
            source_code: 'cvn',
            source_table: 'typloi',
          },
        ],
      ],
      [
        'organ_types',
        [
          {
            chamber: 'senat',
            code: 'typorg:COM',
            label: 'commission permanente',
            source_code: 'COM',
            source_table: 'typorg',
          },
        ],
      ],
      [
        'amendment_fates',
        [
          { chamber: 'assemblee', code: 'A discuter', label: 'A discuter', fate: null },
          {
            chamber: 'senat',
            code: 'irr:1',
            label: 'Irrecevable art. 40 C',
            source_code: '1',
            source_table: 'irr',
          },
        ],
      ],
      [
        'vote_codes',
        [
          {
            chamber: 'senat',
            code: 'stavot:12',
            label: 'Déport',
            source_code: '12',
            source_table: 'stavot',
          },
        ],
      ],
    ] as const;
    await editToolSnapshot((db) => {
      const insertRef = db.prepare(`INSERT INTO reference_values
        (source_id,revision,topic,chamber,code,label,detail)
        VALUES ('fixture','v1',?,?,?,?,?)`);
      for (const [topic, items] of cases)
        for (const { chamber, code, label, ...detail } of items)
          insertRef.run(topic, chamber, code, label, JSON.stringify(detail));
    });
    for (const [topic, items] of cases) {
      const result = await runToolContract(listReferenceTool, {
        topic,
        codes: items.map((item) => item.code),
      });
      readSuccess(result, { topic, unknown_codes: [], notice: null });
      expect(result.structuredContent).toHaveProperty('items', items);
    }

    // Source status columns stay null until a source has been imported.
    readSuccess(await runToolContract(listReferenceTool, { topic: 'data_status' }), {
      items: expect.arrayContaining([
        expect.objectContaining({
          source_id: 'sn-dosleg',
          published_at: null,
          etag: null,
          last_modified: '2025-02-10',
          md5: null,
          generation: null,
        }),
      ]),
    });
  });
});

describe('cold mirror', () => {
  toolSnapshot(false);

  it('returns the rows the first import publishes for baseline vote codes and filters them when codes are supplied', async () => {
    const full = await runToolContract(listReferenceTool, { topic: 'vote_codes' });
    readSuccess(full, { topic: 'vote_codes', notice: expect.stringContaining('mirror:init') });
    // Same code, label, source_code and source_table as the imported DOSLEG posvot and an-scrutins rows.
    expect(full.structuredContent).toHaveProperty('items', [
      {
        chamber: 'senat',
        code: 'posvot:1',
        label: 'pour',
        source_code: '1',
        source_table: 'posvot',
      },
      {
        chamber: 'senat',
        code: 'posvot:2',
        label: 'contre',
        source_code: '2',
        source_table: 'posvot',
      },
      {
        chamber: 'senat',
        code: 'posvot:3',
        label: 'abstention',
        source_code: '3',
        source_table: 'posvot',
      },
      {
        chamber: 'senat',
        code: 'posvot:4',
        label: 'non-votant',
        source_code: '4',
        source_table: 'posvot',
      },
      { chamber: 'assemblee', code: 'SPO', label: 'scrutin public ordinaire' },
      { chamber: 'assemblee', code: 'SPS', label: 'scrutin public solennel' },
      { chamber: 'assemblee', code: 'MOC', label: 'motion de censure' },
      { chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' },
      { chamber: 'assemblee', code: 'MG', label: 'Membre du gouvernement' },
      { chamber: 'assemblee', code: 'PSE', label: 'Président de séance' },
    ]);
    expect(Object.hasOwn(full.structuredContent ?? {}, 'unknown_codes')).toBe(false);

    // A bare Sénat number is unknown before the import as after it, and status codes wait for the import.
    expect(
      readSuccess(
        await runToolContract(listReferenceTool, {
          topic: 'vote_codes',
          codes: ['posvot:1', '1', 'PAN', 'stavot:1'],
        }),
        {
          topic: 'vote_codes',
          items: [
            {
              chamber: 'senat',
              code: 'posvot:1',
              label: 'pour',
              source_code: '1',
              source_table: 'posvot',
            },
            { chamber: 'assemblee', code: 'PAN', label: 'Président de l’Assemblée nationale' },
          ],
          unknown_codes: ['1', 'stavot:1'],
          notice: expect.stringContaining('mirror:init'),
        },
      ),
    ).toContain('mirror:init');

    for (const topic of [
      'groups',
      'procedures',
      'act_codes',
      'organ_types',
      'amendment_fates',
    ] as const) {
      expect(
        readSuccess(await runToolContract(listReferenceTool, { topic, codes: ['SOC'] }), {
          topic,
          items: [],
          unknown_codes: ['SOC'],
          notice: expect.stringContaining('mirror:init'),
        }),
      ).toContain('mirror:init');
    }

    for (const topic of ['identifiers', 'coverage', 'data_status'] as const) {
      readError(
        await runToolContract(listReferenceTool, { topic, codes: ['SOC'] }),
        JsonRpcErrorCode.ValidationError,
        'act_codes',
        'invalid_selector',
      );
    }
  });

  it('keeps identifiers and coverage available before the first import', async () => {
    expect(
      readSuccess(await runToolContract(listReferenceTool, { topic: 'identifiers' }), {
        sources: [],
        items: expect.arrayContaining([expect.objectContaining({ entity: 'amendment' })]),
      }),
    ).toContain('mirror:init');
    readSuccess(await runToolContract(listReferenceTool, { topic: 'coverage' }), {
      items: expect.arrayContaining([
        expect.objectContaining({ chamber: 'senat', family: 'amendments' }),
      ]),
    });
  });

  it('returns typed initialization recovery for required data on both surfaces', async () => {
    const result = await runToolContract(searchMembersTool, {});
    expect(
      readError(result, JsonRpcErrorCode.ServiceUnavailable, 'mirror:init', 'mirror_not_ready'),
    ).toContain('data_status');
    expect(result.structuredContent).toHaveProperty(
      'error.data.recovery.hint',
      expect.stringContaining('mirror:init'),
    );
  });
});
