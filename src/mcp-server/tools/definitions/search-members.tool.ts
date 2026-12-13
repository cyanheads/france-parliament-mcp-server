/**
 * @fileoverview Find deputies and senators by French name, status, constituency, group or committee. Use a returned ID with frparl_get_member.
 * @module mcp-server/tools/definitions/search-members
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  dispatchSearch,
  searchUnavailableError,
} from '../../../services/parliament/search-dispatch.js';
import {
  chamber,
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
      id: z.string().describe('Member ID for frparl_get_member.'),
      chamber: recordChamber,
      name: z.string().describe('Published full name.'),
      status: z.enum(['current', 'former']).describe('Membership status in this roster.'),
      group_code: z.string().nullable().describe('Current or last known political group code.'),
      group_name: z.string().nullable().describe('Current or last known political group name.'),
      department: z.string().nullable().describe('Published department name.'),
      department_code: z
        .string()
        .nullable()
        .describe(
          'Published Assemblée department code or a Sénat code resolved from the INSEE department and overseas territory lists.',
        ),
      constituency: z.string().nullable().describe('Published constituency.'),
      first_date: z.string().nullable().describe('Earliest known mandate start date.'),
      last_date: z.string().nullable().describe('Latest known mandate end date.'),
      other_id: z
        .string()
        .nullable()
        .describe('Verified identity in the other chamber, when linked.'),
      official_url: z.string().nullable().describe('Official member profile URL.'),
    })
    .describe('Member summary.'),
);

export const searchMembersTool = tool('frparl_search_members', {
  description:
    'Find deputies and senators by French name, status, constituency, group or committee. Use a returned ID with frparl_get_member.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery: 'Use at least one searchable French name word.',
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
    status: z.enum(['current', 'former']).optional().describe('Current or former member.'),
    group: optionalText('Political group code or words from its name.'),
    department: optionalText(
      'Department or Sénat constituency name or code (1–9 or 01–09; 99 or 099 for French citizens abroad). Recognized full INSEE and overseas names resolve to their exact code across both chambers; partial or historical names match by word.',
    ),
    committee: optionalText('Committee identifier or words from its name.'),
    ...pagination,
  }),
  output,
  enrichment: pageContext,
  enrichmentTrailer: pageTrailer,
  async handler(input, ctx) {
    const limit = Math.min(input.limit ?? 25, 100);
    const result = await dispatchSearch(
      { family: 'members', input: { ...input, limit } },
      ctx.signal,
    );
    const emptyNotice =
      input.chamber === 'senat'
        ? 'Try a Sénat constituency name or code, or broaden the other filters.'
        : input.chamber === 'assemblee'
          ? 'Try a department name or code, or broaden the other filters. Former deputies outside the 17th legislature roster are absent.'
          : input.department
            ? 'Try a department or constituency name or code, or broaden the other filters.'
            : 'Try dropping status or committee. Use fewer name words or remove a group filter.';
    ctx.enrich(searchContext(input, limit, result, emptyNotice));
    return output.parse(result);
  },
  format: render,
});
