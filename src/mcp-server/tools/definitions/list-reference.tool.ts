/**
 * @fileoverview Discover identifiers, source status, coverage and chamber-specific codes.
 * @module mcp-server/tools/definitions/list-reference
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { listReference, topics } from '../../../services/parliament/reference.js';
import { credits, readOnly, render } from '../parliament-tool.js';

const entry = z
  .looseObject({
    entity: z.string().optional().describe('Entity named by the identifiers topic.'),
    accepted: z.string().optional().describe('Accepted identifier forms for that entity.'),
    chamber: z
      .string()
      .optional()
      .describe('Chamber whose vocabulary or coverage this entry describes.'),
    code: z
      .string()
      .optional()
      .describe(
        'Published reference code. For procedures, use this code in frparl_search_dossiers.',
      ),
    organ_id: z.string().optional().describe('Assemblée organ identifier for a political group.'),
    label: z.string().nullable().optional().describe('Published label for the code, if known.'),
    family: z.string().optional().describe('Record family in a coverage entry.'),
    scope: z.string().optional().describe('Published scope for a baseline coverage entry.'),
    stage: z
      .string()
      .nullable()
      .optional()
      .describe('Amendment stage for observed coverage, if applicable.'),
    first_date: z.string().nullable().optional().describe('Earliest observed calendar date.'),
    last_date: z.string().nullable().optional().describe('Latest observed calendar date.'),
    records: z.int().optional().describe('Rows observed for this chamber, family and stage.'),
    source_id: z.string().optional().describe('Dataset identifier in data_status.'),
    url: z.string().optional().describe('Official data download or publication feed URL.'),
    dataset_url: z.string().optional().describe('Official dataset page.'),
    producer: z.string().optional().describe('Chamber publishing the source.'),
    revision: z
      .string()
      .nullable()
      .optional()
      .describe('Verified source revision. Null until a revision is available.'),
    last_success: z.string().nullable().optional().describe('Time of the last successful import.'),
    last_attempt: z.string().nullable().optional().describe('Time of the latest refresh attempt.'),
    last_error: z
      .string()
      .nullable()
      .optional()
      .describe('Reason the last refresh failed, when applicable.'),
    rows: z.record(z.string(), z.int()).optional().describe('Imported row counts by table.'),
    skipped: z
      .record(z.string(), z.int())
      .optional()
      .describe('Counts by reason of source rows dropped, or imported with a missing link.'),
    pending: z.int().optional().describe('Source records pending import.'),
  })
  .describe('Topic-specific identifier, coverage, source status or vocabulary entry.');

export const listReferenceTool = tool('frparl_list_reference', {
  description:
    'Look up parliamentary identifiers, political groups, procedures, act codes, vote codes, organ types and amendment fates, optionally filtered to specific codes. Use coverage for historical scope and data_status for source revisions and readiness.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'Non-blank codes are supplied for identifiers, coverage, or data_status.',
      recovery:
        'Use codes only with groups, procedures, act_codes, vote_codes, organ_types, or amendment_fates, or omit codes for the full table.',
      thrownBy: 'service',
    },
  ],
  input: z.object({
    topic: z.enum(topics).describe('Reference table or mirror status to return.'),
    codes: z
      .array(z.string())
      .optional()
      .describe(
        'Exact reference codes to look up in groups, procedures, act_codes, vote_codes, organ_types, or amendment_fates. Omit or pass empty to return the full table.',
      ),
  }),
  output: z.object({
    topic: z.enum(topics).describe('Selected topic.'),
    items: z.array(entry).describe('Entries in the selected reference table.'),
    unknown_codes: z
      .array(z.string())
      .optional()
      .describe(
        'Requested codes absent from the selected reference table, in request order. Present only when non-blank codes were supplied.',
      ),
    sources: credits,
  }),
  enrichment: {
    notice: z
      .string()
      .nullable()
      .describe(
        'Initialization guidance when the mirror is cold, or recovery guidance when requested codes were not found.',
      ),
  },
  async handler({ topic, codes }, ctx) {
    const { notice, ...result } = await listReference(topic, codes);
    ctx.enrich({ notice });
    return result;
  },
  format: render,
});
