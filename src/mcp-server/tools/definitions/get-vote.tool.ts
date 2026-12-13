/**
 * @fileoverview Read a roll call with its published tallies and page through named positions.
 * @module mcp-server/tools/definitions/get-vote
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  identifierGuide,
  invalid,
  sessionStart,
} from '../../../services/parliament/identifiers.js';
import { dissentEvaluabilityNotice, getVote } from '../../../services/parliament/vote-queries.js';
import {
  jsonRecord,
  offset,
  optionalText,
  provenance,
  readOnly,
  render,
} from '../parliament-tool.js';

export const getVoteTool = tool('frparl_get_vote', {
  description:
    'Read a roll call, its group breakdown, corrections, linked amendments and a page of named positions. Sénat group totals are derived from dated memberships.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery: 'Use one ID from frparl_search_votes, or supply both Sénat session and number.',
    },
    {
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'mirror_not_ready',
      when: 'The first import has not published a readable snapshot.',
      recovery: 'Check frparl_list_reference with topic data_status for initialization guidance.',
    },
  ],
  input: z.object({
    id: optionalText(
      `${identifierGuide.vote} Find IDs with frparl_search_votes. Supply either id or both session and number.`,
    ),
    session: optionalText('Sénat session start year or consecutive YYYY-YYYY. Pair with number.'),
    number: z
      .int()
      .positive()
      .optional()
      .describe('Sénat roll-call number within the specified session.'),
    positions_limit: z
      .int()
      .positive()
      .default(25)
      .describe('Positions per page. Defaults to 25. Larger requests are clamped to 600.'),
    offset,
    position: z
      .enum(['pour', 'contre', 'abstention', 'non_votant'])
      .optional()
      .describe('Show only the named position.'),
    group: optionalText(
      'Filter named positions by group code or words in its label, including verified Sénat AMELI aliases on the vote date and dated Assemblée groups on anonymous PO0 votes.',
    ),
    against_group: z
      .boolean()
      .optional()
      .describe(
        'Keep positions differing from the known Assemblée counted plurality or Sénat group majority. Excludes Non inscrits (NI), institutional non-votes and non-votes by the serving Sénat president.',
      ),
  }),
  output: z.object({
    found: z.boolean().describe('Whether the vote resolved.'),
    vote: z
      .looseObject({
        id: z.string().optional().describe('Resolved roll-call identifier.'),
        number: z.string().nullable().optional().describe('Published roll-call number.'),
        title: z.string().nullable().optional().describe('Published French title.'),
        date: z.string().nullable().optional().describe('Roll-call calendar date.'),
        outcome: z.string().nullable().optional().describe('Announced result.'),
        official_url: z.string().nullable().optional().describe('Official roll-call URL.'),
        dossier_id: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Linked dossier ID for frparl_get_dossier when the vote resolves to a single dossier; null when unlinked or linked to multiple dossiers.',
          ),
        dossier_ids: z
          .array(z.string())
          .optional()
          .describe(
            'Sorted linked legislative dossier IDs for frparl_get_dossier. Empty when unlinked, one ID for single-dossier votes, or multiple IDs for multi-dossier votes such as Article 49.3 censure motions.',
          ),
        tallies: jsonRecord
          .nullable()
          .optional()
          .describe('Published counts by measure or voting position.'),
        groups: z
          .array(jsonRecord)
          .optional()
          .describe(
            'Group totals, majority and its provenance. Assemblée groups also include counted_majority from the original tally, null for tied, zero or incomplete counts.',
          ),
        corrections: z
          .array(jsonRecord)
          .optional()
          .describe(
            'Published corrections to individual votes. Assemblée corrections include unpacked dysfonctionnement rows with canonical position and source_position.',
          ),
        amendments: z
          .array(jsonRecord)
          .optional()
          .describe(
            'Published amendment numbers and linked amendment IDs when resolved. For a missing ID, use number and text_id in frparl_search_amendments.',
          ),
        positions: z
          .array(jsonRecord)
          .optional()
          .describe('Named positions matching the requested page and filters.'),
        positions_total: z.int().optional().describe('Total named positions matching the filters.'),
        next_offset: z
          .int()
          .nullable()
          .optional()
          .describe('Start the next positions page here. Null at the end.'),
        comparable_positions: z
          .int()
          .nonnegative()
          .optional()
          .describe(
            'Eligible positions matching the other filters with a known group and group majority when against_group is true, before paging.',
          ),
        not_comparable_positions: z
          .int()
          .nonnegative()
          .optional()
          .describe(
            'Eligible positions matching the other filters lacking a usable group majority comparison when against_group is true (anonymous Assemblée PO0 blocks, ties, incomplete tallies, unresolved groups, or missing positions), before paging.',
          ),
      })
      .nullable()
      .describe('Full vote detail and a page of positions, or null for an unknown vote.'),
    ...provenance,
  }),
  enrichmentTrailer: { notices: { render: (value) => JSON.stringify(value) } },
  enrichment: {
    next_offset: z.int().nullable().describe('Starting offset of the next positions page.'),
    effective_limit: z.int().describe('Maximum named positions on this page.'),
    notices: z.array(z.string()).describe('Limit and lookup notices.'),
  },
  async handler(input, ctx) {
    if (input.id ? Boolean(input.session || input.number) : !input.session || !input.number)
      invalid('id', 'Provide either a vote ID or both Sénat session and number.');
    const id = input.id ?? `scr${sessionStart(input.session ?? '')}-${input.number}`;
    const limit = Math.min(600, input.positions_limit);
    const result = await getVote(id, { ...input, positions_limit: limit });
    const notices: string[] = [];
    if (limit !== input.positions_limit)
      notices.push(`Requested ${input.positions_limit} positions; the maximum is 600.`);
    if (!result.found) notices.push('Use frparl_search_votes to find a vote ID.');
    const total = result.vote?.positions_total;
    if (typeof total === 'number' && total > 0 && input.offset >= total)
      notices.push('The offset is past the last named position. Start again at offset 0.');
    if (total === 0 && (input.position || input.group || input.against_group))
      notices.push(
        input.against_group
          ? 'No named positions match these filters. To search all named positions, omit against_group, group and position.'
          : 'No named positions match these filters. Try removing the position or group filter.',
      );
    const evaluabilityNotice = dissentEvaluabilityNotice(
      result.vote?.comparable_positions,
      result.vote?.not_comparable_positions,
    );
    if (evaluabilityNotice) notices.push(evaluabilityNotice);
    ctx.enrich({
      next_offset: typeof result.vote?.next_offset === 'number' ? result.vote.next_offset : null,
      effective_limit: limit,
      notices,
    });
    return result;
  },
  format: render,
});
