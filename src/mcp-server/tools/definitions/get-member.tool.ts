/**
 * @fileoverview Read a deputy or senator’s mandates, memberships, official profile and recorded voting counts by ID.
 * @module mcp-server/tools/definitions/get-member
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { identifierGuide } from '../../../services/parliament/identifiers.js';
import { getMember, memberSections } from '../../../services/parliament/member-queries.js';
import { jsonRecord, provenance, readOnly, render } from '../parliament-tool.js';

export const getMemberTool = tool('frparl_get_member', {
  description:
    'Read a deputy or senator’s mandates, memberships, official profile and recorded voting counts by ID.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery:
        'Use an ID from frparl_search_members or consult frparl_list_reference with topic identifiers.',
    },
    {
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'mirror_not_ready',
      when: 'The first import has not published a readable snapshot.',
      recovery: 'Check frparl_list_reference with topic data_status for initialization guidance.',
    },
  ],
  input: z.object({
    id: z
      .string()
      .trim()
      .min(1)
      .describe(`${identifierGuide.member} Find IDs with frparl_search_members.`),
    sections: z
      .array(z.enum(memberSections))
      .optional()
      .describe(
        'Member sections to return. Omit for all sections or pass an empty list for only the resolved ID.',
      ),
  }),
  output: z.object({
    found: z.boolean().describe('Whether the identifier resolved.'),
    member: z
      .looseObject({
        id: z.string().optional().describe('Resolved member identifier.'),
        identities: z
          .array(jsonRecord)
          .optional()
          .describe('Official identity records for one or both chambers.'),
        mandates: z
          .array(jsonRecord)
          .optional()
          .describe('Mandates with dated terms and published causes.'),
        memberships: z
          .array(jsonRecord)
          .optional()
          .describe('Dated group, committee and other organ memberships.'),
        recorded_positions: z
          .array(
            z
              .looseObject({
                chamber: z.string().describe('Chamber that recorded the positions.'),
                positions: z
                  .int()
                  .describe('Named positions recorded for the member in this chamber.'),
              })
              .describe('Position count in one chamber.'),
          )
          .optional()
          .describe('Counts by chamber with named voting records.'),
      })
      .nullable()
      .describe('Selected member detail, or null for a well-formed unknown ID.'),
    ...provenance,
  }),
  enrichment: { notice: z.string().nullable().describe('Recovery guidance for an unknown ID.') },
  async handler({ id, sections }, ctx) {
    const result = await getMember(id, sections);
    ctx.enrich({
      notice: result.found ? null : 'Use frparl_search_members to find a matching ID.',
    });
    return result;
  },
  format: render,
});
