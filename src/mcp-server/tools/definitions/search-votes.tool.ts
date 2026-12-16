/**
 * @fileoverview Search roll calls by topic, dossier, dates, or outcome. Set member_id for a voting record and against_group to find departures from the member’s group majority.
 * @module mcp-server/tools/definitions/search-votes
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { identifierGuide } from '../../../services/parliament/identifiers.js';
import {
  dispatchSearch,
  searchUnavailableError,
} from '../../../services/parliament/search-dispatch.js';
import { dissentEvaluabilityNotice } from '../../../services/parliament/vote-queries.js';
import {
  chamber,
  dates,
  optionalText,
  pageContext,
  pageOutput,
  pageTrailer,
  pagination,
  query,
  readOnly,
  recordChamber,
  render,
  searchContext,
} from '../parliament-tool.js';

const output = pageOutput(
  z
    .looseObject({
      id: z.string().describe('Roll-call ID for frparl_get_vote.'),
      chamber: recordChamber,
      number: z.string().nullable().describe('Published roll-call number.'),
      date: z.string().nullable().describe('Roll-call calendar date.'),
      title: z.string().nullable().describe('Published French title.'),
      outcome: z.string().nullable().describe('Announced result.'),
      vote_type: z.string().nullable().describe('Published vote type where supplied.'),
      dossier_id: z
        .string()
        .nullable()
        .describe(
          'Linked legislative dossier ID when the vote resolves to a single dossier; null when unlinked or linked to multiple dossiers.',
        ),
      dossier_ids: z
        .array(z.string())
        .describe(
          'Sorted linked legislative dossier IDs for frparl_get_dossier. Empty when unlinked, one ID for single-dossier votes, or multiple IDs for multi-dossier votes such as Article 49.3 censure motions.',
        ),
      vote_link: z.string().nullable().describe('Provenance of the dossier link where supplied.'),
      official_url: z.string().nullable().describe('Official roll-call URL.'),
      tallies: z
        .json()
        .nullable()
        .describe('Published roll-call counts keyed by measure or voting position.'),
      groups: z
        .array(
          z
            .object({
              group_key: z
                .string()
                .describe('Distinct group block identifier within the roll call.'),
              group_code: z.string().nullable().describe('Known group code.'),
              label: z.string().nullable().describe('Known group name.'),
              pour: z.int().nullable().describe('Votes in favor.'),
              contre: z.int().nullable().describe('Votes against.'),
              abstention: z.int().nullable().describe('Recorded abstentions.'),
              non_votant: z.int().nullable().describe('Recorded non-voters.'),
              majority: z.string().nullable().describe('Published or derived group majority.'),
              provenance: z.string().nullable().describe('Source of the group totals.'),
              counted_majority: z
                .enum(['pour', 'contre', 'abstention'])
                .nullable()
                .optional()
                .describe('Assemblée-only positive plurality, null for ties or missing counts.'),
            })
            .describe('One published Assemblée group block or derived Sénat group.'),
        )
        .optional()
        .describe('Compact group breakdown when include_groups is true.'),
      has_corrections: z
        .boolean()
        .describe(
          'Whether the chamber published a correction (mise au point) to this roll call. Covers the whole vote, even on a member search; frparl_get_vote lists the published entries. Positions, tallies and majorities stay as recorded.',
        ),
      member_id: z.string().optional().describe('Matched identity when filtering by member.'),
      position: z
        .string()
        .nullable()
        .optional()
        .describe('Recorded voting position when filtering by member.'),
      corrected_position: z
        .enum(['pour', 'contre', 'abstention', 'non_votant'])
        .nullable()
        .optional()
        .describe(
          'Assemblée rows of a member search: the position this deputy declared in a published correction, reported beside the recorded position and never applied to it. Null when no stored correction names the deputy. Absent on Sénat rows (their corrections name senators in free text), without member_id, and where the stored entries cannot settle it (an entry naming no deputy or without a canonical position, or entries that disagree).',
        ),
      delegation: z
        .int()
        .nullable()
        .optional()
        .describe('Delegated vote indicator when filtering by member, if published.'),
      cause: z
        .string()
        .nullable()
        .optional()
        .describe('Published Assemblée cause code for the recorded member position.'),
      status: z
        .string()
        .nullable()
        .optional()
        .describe('Published voting status when filtering by member.'),
      group_code: z
        .string()
        .nullable()
        .optional()
        .describe('Member’s known group at the vote, when filtering by member.'),
      group_majority: z
        .string()
        .nullable()
        .optional()
        .describe('Known group majority position when filtering by member.'),
      counted_majority: z
        .enum(['pour', 'contre', 'abstention'])
        .nullable()
        .optional()
        .describe(
          'Unique positive plurality from the original group tally in Assemblée member results. Null for tied, zero or incomplete counts or an unresolved group.',
        ),
      majority_provenance: z
        .string()
        .nullable()
        .optional()
        .describe('Source of the group majority when filtering by member.'),
    })
    .describe('Roll-call summary, with voting position fields when filtered by member.'),
).extend({
  comparable_positions: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Eligible matching positions with a known group and group majority when against_group is true, across all pages.',
    ),
  not_comparable_positions: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      'Eligible matching positions lacking a usable group majority comparison when against_group is true (anonymous Assemblée PO0 blocks, ties, incomplete tallies, unresolved groups, or missing positions), across all pages.',
    ),
});

export const searchVotesTool = tool('frparl_search_votes', {
  description:
    'Search roll calls by topic, dossier, dates, or outcome. Set member_id for a voting record and against_group to find departures from the member’s group majority.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery:
        'Use title words and an ordered date range. Supply member_id for position filters and keep chamber-specific filters within their chamber.',
    },
    {
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'mirror_not_ready',
      when: 'The first import has not published a readable snapshot.',
      recovery: 'Check frparl_list_reference with topic data_status for initialization guidance.',
    },
    searchUnavailableError,
  ],
  input: z.object({
    query,
    chamber,
    dossier_id: optionalText(
      'Assemblée DLR UID, Sénat signet, or official dossier URL from frparl_search_dossiers (not a vote, member, text, or amendment ID).',
    ),
    include_groups: z
      .boolean()
      .optional()
      .describe('Include compact group tallies and majority on each roll call. Defaults to false.'),
    member_id: optionalText(`${identifierGuide.member} Find IDs with frparl_search_members.`),
    position: z
      .enum(['pour', 'contre', 'abstention', 'non_votant'])
      .optional()
      .describe('Member position. Requires member_id.'),
    against_group: z
      .boolean()
      .optional()
      .describe(
        'Keep recorded positions differing from the Assemblée counted plurality or the Sénat group majority, excluding Non inscrits (NI), institutional non-votes, and non-votes by the serving President of the Sénat. Requires member_id.',
      ),
    outcome: z.enum(['adopted', 'rejected']).optional().describe('Announced result.'),
    type: z.enum(['ordinaire', 'solennel', 'censure']).optional().describe('Assemblée vote type.'),
    amendment_number: optionalText(
      'Published Sénat amendment number, for example I-664. Matches regardless of case or rectification suffix.',
    ),
    ...dates,
    ...pagination,
  }),
  output,
  enrichment: pageContext,
  enrichmentTrailer: pageTrailer,
  async handler(input, ctx) {
    const limit = Math.min(input.limit ?? 25, 100);
    const result = await dispatchSearch(
      { family: 'votes', input: { ...input, limit } },
      ctx.signal,
    );
    const context = searchContext(
      { ...input, ...result.applied },
      limit,
      result,
      'Try the French vote title or broaden the dates. Some roll calls lack a dossier link.',
      input.member_id
        ? 'Assemblée voting records contain named participants. Sénat roll calls generally list the full roster.'
        : undefined,
    );
    const evaluabilityNotice = dissentEvaluabilityNotice(
      result.comparable_positions,
      result.not_comparable_positions,
    );
    if (evaluabilityNotice) context.notices.push(evaluabilityNotice);
    ctx.enrich(context);
    return output.parse(result);
  },
  format: render,
});
