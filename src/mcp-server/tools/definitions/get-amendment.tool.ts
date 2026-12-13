/**
 * @fileoverview Resolve amendments in request order, including recent Assemblée publications.
 * @module mcp-server/tools/definitions/get-amendment
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  amendmentSections,
  getAmendments,
} from '../../../services/parliament/amendment-queries.js';
import { jsonRecord, provenance, readOnly, render } from '../parliament-tool.js';

export const getAmendmentTool = tool('frparl_get_amendment', {
  description:
    'Read published amendments, signers, proposed text and rationale, and linked votes. Resolve up to ten IDs per call, including recent Assemblée publications sourced live when needed.',
  annotations: { ...readOnly, openWorldHint: true },
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'None of the supplied strings is a well-formed amendment ID.',
      recovery:
        'Use frparl_search_amendments to obtain amendment IDs or consult frparl_list_reference with topic identifiers.',
    },
    {
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'mirror_not_ready',
      when: 'The first import has not published a readable snapshot.',
      recovery: 'Check frparl_list_reference with topic data_status for initialization guidance.',
    },
  ],
  input: z.object({
    ids: z
      .array(z.string().trim())
      .min(1)
      .describe(
        'Assemblée AMANR UIDs, official Assemblée amendment URLs (/dyn/<legislature>/amendements/AMANR…), or senat:amd:<number> IDs from frparl_search_amendments, in desired order. Extra IDs are returned for a following call.',
      ),
    sections: z
      .array(z.enum(amendmentSections))
      .optional()
      .describe(
        'Amendment sections to return: text (dispositif and expose), signers, relations, votes, or detail (source-specific fields). Omit for all sections or pass an empty list for base identity and lifecycle fields only.',
      ),
  }),
  output: z.object({
    items: z
      .array(
        z
          .looseObject({
            id: z.string().optional().describe('Resolved amendment identifier.'),
            number: z
              .string()
              .nullable()
              .optional()
              .describe('Published amendment number on the text.'),
            public_text_id: z
              .string()
              .nullable()
              .optional()
              .describe('Public identifier of the amended text.'),
            dossier_id: z.string().nullable().optional().describe('Linked legislative dossier ID.'),
            article: z
              .string()
              .nullable()
              .optional()
              .describe('Published division or article being amended.'),
            filing_date: z.string().nullable().optional().describe('Filing calendar date.'),
            stage: z.string().nullable().optional().describe('Committee or public sitting stage.'),
            fate: z
              .string()
              .nullable()
              .optional()
              .describe('Normalized outcome when recognized, including fell for Tombé.'),
            raw_fate: z
              .string()
              .nullable()
              .optional()
              .describe('Published outcome, including unrecognized values.'),
            superseded: z
              .literal(true)
              .optional()
              .describe('A later Sénat revision supersedes this filing.'),
            superseded_by: z
              .string()
              .optional()
              .describe('Amendment ID of the unique latest revision when known.'),
            dispositif: z
              .string()
              .nullable()
              .optional()
              .describe('Published proposed text, preserving source HTML when present.'),
            expose: z
              .string()
              .nullable()
              .optional()
              .describe('Published rationale, preserving source HTML when present.'),
            official_url: z.string().nullable().optional().describe('Official amendment URL.'),
            signers: z
              .array(jsonRecord)
              .optional()
              .describe('Lead author and cosigners with available member identifiers.'),
            relations: z
              .array(jsonRecord)
              .optional()
              .describe('Published relationships to other amendments.'),
            votes: z.array(jsonRecord).optional().describe('Linked roll calls where resolved.'),
            source: jsonRecord
              .optional()
              .describe('Individual source attribution when retrieved live.'),
          })
          .describe(
            'Selected amendment record, with source-specific fields when detail is included.',
          ),
      )
      .describe('Amendments found in request order.'),
    not_found: z.array(z.string()).describe('Confirmed missing IDs.'),
    invalid: z
      .array(
        z
          .object({
            id: z.string().describe('Malformed input after trimming whitespace.'),
            reason: z.string().describe('Accepted amendment identifier formats.'),
          })
          .describe('One malformed amendment selector.'),
      )
      .describe('Malformed strings among the first ten entries, in input order.'),
    failures: z
      .array(
        z
          .object({
            id: z.string().describe('Requested amendment ID.'),
            reason: z
              .string()
              .describe(
                'The live_amendment_unavailable reason means the lookup could not finish. Retry that ID.',
              ),
          })
          .describe('A retryable live lookup failure.'),
      )
      .describe('Unconfirmed IDs whose live lookup failed and can be retried.'),
    remaining_ids: z
      .array(z.string())
      .describe('IDs beyond the first ten, to pass to the next call.'),
    ...provenance,
    continuation: z
      .object({
        tool: z.literal('frparl_get_amendment').describe('Tool to continue with.'),
        args: z
          .object({
            ids: z.array(z.string()).describe('Unprocessed IDs in request order.'),
            sections: z
              .array(z.enum(amendmentSections))
              .optional()
              .describe('Selected sections preserved for the next batch.'),
          })
          .describe('Arguments for the continuation.'),
      })
      .nullable()
      .describe('Next call when the input exceeded ten IDs.'),
  }),
  enrichment: { notice: z.string().nullable().describe('Recovery guidance for missing IDs.') },
  async handler({ ids, sections }, ctx) {
    const result = await getAmendments(ids, ctx.signal, sections);
    ctx.enrich({
      notice: result.not_found.length
        ? 'Use frparl_search_amendments to discover matching IDs.'
        : null,
    });
    return {
      ...result,
      continuation: result.remaining_ids.length
        ? {
            tool: 'frparl_get_amendment' as const,
            args: {
              ids: result.remaining_ids,
              ...(sections !== undefined && { sections: [...new Set(sections)] }),
            },
          }
        : null,
    };
  },
  format: render,
});
