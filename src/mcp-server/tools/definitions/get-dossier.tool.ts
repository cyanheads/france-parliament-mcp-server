/**
 * @fileoverview Follow a legislative dossier across chambers, including its readings, texts, promulgation and newest 25 linked roll calls.
 * @module mcp-server/tools/definitions/get-dossier
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  dossierSections,
  getDossier,
  timelineDetails,
} from '../../../services/parliament/dossier-queries.js';
import { jsonRecord, provenance, readOnly, render } from '../parliament-tool.js';

export const getDossierTool = tool('frparl_get_dossier', {
  description:
    'Follow a legislative dossier across chambers, including its readings, texts, promulgation and newest 25 linked roll calls.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery:
        'Use an ID from frparl_search_dossiers or consult frparl_list_reference with topic identifiers.',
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
      .describe(
        'Assemblée DLR UID, Sénat signet, or official dossier URL (not a member, vote, text, or amendment ID). Find IDs with frparl_search_dossiers.',
      ),
    sections: z
      .array(z.enum(dossierSections))
      .optional()
      .describe(
        'Dossier sections to return. Omit for all sections or pass an empty list for only the resolved ID and link source.',
      ),
    timeline_detail: z
      .enum(timelineDetails)
      .optional()
      .describe(
        'Timeline verbosity: full (default) keeps raw source act fields; compact returns core timeline fields plus derived Assemblée conclusion, conclusion_code, and vote_ids. Ignored when sections omits timeline.',
      ),
  }),
  output: z.object({
    found: z.boolean().describe('Whether the identifier resolved.'),
    dossier: z
      .looseObject({
        id: z.string().optional().describe('Resolved dossier identifier.'),
        link_source: z
          .string()
          .optional()
          .describe('Published cross-chamber reference (senatChemin, url_an, or none).'),
        dossiers: z
          .array(jsonRecord)
          .optional()
          .describe(
            'Chamber records with status, promulgation, official links and act dates relative to snapshot publication.',
          ),
        timeline: z
          .array(jsonRecord)
          .optional()
          .describe(
            'Legislative acts, including dates, stages, published organs, and derived Assemblée conclusion, conclusion_code, and vote_ids when present.',
          ),
        texts: z
          .array(jsonRecord)
          .optional()
          .describe('Associated published texts and their public identifiers.'),
        event_texts: z
          .array(jsonRecord)
          .optional()
          .describe('Links between individual acts and published texts.'),
        votes: z.array(jsonRecord).optional().describe('Up to 25 of the newest linked roll calls.'),
        vote_total: z.int().optional().describe('Total linked roll calls across both chambers.'),
        vote_continuation: z
          .looseObject({
            tool: z.literal('frparl_search_votes').describe('Tool for the remaining linked votes.'),
            args: z
              .looseObject({
                dossier_id: z.string().describe('Dossier ID to keep filtering by.'),
                offset: z.int().describe('Starting row for the next page.'),
              })
              .describe('Arguments for the next page of linked votes.'),
          })
          .nullable()
          .optional()
          .describe('Continuation call, or null when all linked votes fit.'),
      })
      .nullable()
      .describe('Requested dossier detail, or null for a well-formed unknown ID.'),
    ...provenance,
  }),
  enrichment: { notice: z.string().nullable().describe('Recovery guidance for an unknown ID.') },
  async handler({ id, sections, timeline_detail }, ctx) {
    const result = await getDossier(id, sections, timeline_detail);
    ctx.enrich({
      notice: result.found ? null : 'Use frparl_search_dossiers to find a matching ID.',
    });
    return result;
  },
  format: render,
});
