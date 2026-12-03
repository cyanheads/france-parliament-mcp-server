/**
 * @fileoverview Find legislative dossiers across both chambers by French title, procedure, state, origin or latest act date. Explicitly linked dossiers appear once.
 * @module mcp-server/tools/definitions/search-dossiers
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  dispatchSearch,
  searchUnavailableError,
} from '../../../services/parliament/search-dispatch.js';
import {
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

const stateDescription =
  'Resolved legislative state: in_progress (under consideration), adopted (approved), promulgated (law formally promulgated), rejected, withdrawn, lapsed (caduc), or merged (Sénat dossier absorbed into another dossier).';

const output = pageOutput(
  z
    .looseObject({
      id: z.string().describe('Dossier ID for frparl_get_dossier.'),
      chamber: recordChamber,
      assemblee_id: z.string().nullable().describe('Assemblée dossier UID when available.'),
      senat_id: z.string().nullable().describe('Sénat dossier signet when available.'),
      title: z.string().nullable().describe('Published French title.'),
      origin: z.string().nullable().describe('Published origin of the procedure.'),
      procedure: z.string().nullable().describe('Procedure value used by the search filter.'),
      state: z.string().nullable().describe(`${stateDescription} Null when unknown.`),
      last_stage: z
        .string()
        .nullable()
        .describe('Stage of the latest act on or before snapshot publication.'),
      last_date: z
        .string()
        .nullable()
        .describe('Date of the latest act on or before snapshot publication, in Paris time.'),
      next_stage: z
        .string()
        .nullable()
        .describe('Stage of the earliest future act, when published.'),
      next_date: z
        .string()
        .nullable()
        .describe('Earliest act date after snapshot publication, when published.'),
      promulgation_date: z.string().nullable().describe('Promulgation date when recorded.'),
      jo_number: z.string().nullable().describe('Journal officiel number when recorded.'),
      link_source: z
        .string()
        .describe('Published cross-chamber reference: senatChemin, url_an, or none.'),
      official_url: z.string().nullable().describe('Official dossier URL.'),
    })
    .describe('Legislative dossier summary.'),
);

export const searchDossiersTool = tool('frparl_search_dossiers', {
  description:
    'Find legislative dossiers across both chambers by French title, procedure, state, origin or latest act date. Explicitly linked dossiers appear once.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery:
        'Use French title words and place the earliest act date in from_date and latest in to_date.',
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
    origin: z
      .enum(['assemblee', 'senat', 'gouvernement'])
      .optional()
      .describe('Published origin of the procedure.'),
    procedure: optionalText(
      'Procedure value from dossier search or source code from frparl_list_reference, topic procedures. A source code can match either chamber of a linked dossier.',
    ),
    state: z
      .enum(['in_progress', 'adopted', 'promulgated', 'rejected', 'withdrawn', 'lapsed', 'merged'])
      .optional()
      .describe(stateDescription),
    ...dates,
    ...pagination,
  }),
  output,
  enrichment: pageContext,
  enrichmentTrailer: pageTrailer,
  async handler(input, ctx) {
    const limit = Math.min(input.limit ?? 25, 100);
    const result = await dispatchSearch(
      { family: 'dossiers', input: { ...input, limit } },
      ctx.signal,
    );
    ctx.enrich(
      searchContext(
        input,
        limit,
        result,
        'Try French title words, remove the date filter, or consult frparl_list_reference procedures.',
      ),
    );
    return output.parse(result);
  },
  format: render,
});
