/**
 * @fileoverview Find amendments by bill, text, author, division, stage, fate, or French words in the amendment. Use returned IDs with frparl_get_amendment to read the full record.
 * @module mcp-server/tools/definitions/search-amendments
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { identifierGuide } from '../../../services/parliament/identifiers.js';
import {
  dispatchSearch,
  searchUnavailableError,
} from '../../../services/parliament/search-dispatch.js';
import {
  chamber,
  dates,
  offset,
  optionalText,
  pageContext,
  pageOutput,
  pageTrailer,
  query,
  readOnly,
  recordChamber,
  render,
  searchContext,
} from '../parliament-tool.js';

const output = pageOutput(
  z
    .looseObject({
      id: z.string().describe('Amendment ID for frparl_get_amendment.'),
      chamber: recordChamber,
      number: z.string().nullable().describe('Published amendment number on the text.'),
      text_id: z.string().nullable().describe('Chamber identifier of the amended text.'),
      public_text_id: z
        .string()
        .nullable()
        .describe('Public text identifier usable as a text_id filter.'),
      dossier_id: z.string().nullable().describe('Linked legislative dossier ID.'),
      article: z.string().nullable().describe('Published division or article being amended.'),
      author_id: z.string().nullable().describe('Lead author’s member ID when identified.'),
      author: z.string().nullable().describe('Published lead author or author label.'),
      cosigner_count: z.int().nullable().describe('Known number of cosigners.'),
      group_code: z.string().nullable().describe('Published political group code.'),
      filing_date: z.string().nullable().describe('Filing calendar date.'),
      stage: z.string().nullable().describe('Committee or public sitting stage.'),
      fate: z
        .string()
        .nullable()
        .describe('Normalized outcome when recognized, including fell for Tombé.'),
      raw_fate: z.string().nullable().describe('Published outcome, including unrecognized values.'),
      official_url: z.string().nullable().describe('Official amendment URL.'),
      dispositif: z
        .string()
        .nullable()
        .optional()
        .describe('Published proposed text when include_text is true.'),
      expose: z
        .string()
        .nullable()
        .optional()
        .describe('Published rationale when include_text is true.'),
    })
    .describe('Amendment summary.'),
);

export const searchAmendmentsTool = tool('frparl_search_amendments', {
  description:
    'Find amendments by published number, bill, text, author, division, stage, fate, or French words in the amendment. Use returned IDs with frparl_get_amendment to read the full record.',
  annotations: readOnly,
  errors: [
    {
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_selector',
      when: 'A selector is malformed or conflicts with another selector.',
      recovery:
        'Choose one text selector, enter searchable French words and order filing dates from earliest to latest. Consult frparl_list_reference with topic identifiers for accepted IDs.',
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
    text_id: optionalText(
      'Assemblée document UID or senat:YYYY:number. Omit when using session and text_number.',
    ),
    session: optionalText(
      'Sénat deposit session start year or consecutive YYYY-YYYY. Pair with text_number.',
    ),
    text_number: optionalText('Sénat text number. Pair with session.'),
    number: optionalText(
      'Exact published amendment number, ignoring case and rectification suffixes. Add text_id to narrow repeated numbers.',
    ),
    dossier_id: optionalText('Official dossier URL or ID from frparl_search_dossiers.'),
    author_id: optionalText(
      `${identifierGuide.member} Find IDs with frparl_search_members. Matches authors and cosigners.`,
    ),
    group: optionalText(
      'Political group code. Accepts published AMELI codes and matching Sénat roster codes from frparl_list_reference with topic groups.',
    ),
    article: optionalText('Words in the targeted division, such as article 4.'),
    stage: z
      .enum(['commission', 'séance', 'seance'])
      .optional()
      .describe('Committee or public sitting.'),
    fate: z
      .enum(['adopted', 'rejected', 'withdrawn', 'not_moved', 'inadmissible', 'fell'])
      .optional()
      .describe('Normalized outcome. Use fell for amendments marked Tombé.'),
    include_text: z
      .boolean()
      .optional()
      .describe('Return full dispositif and exposé for every result. Defaults to false.'),
    ...dates,
    offset,
    limit: z
      .int()
      .positive()
      .optional()
      .describe(
        'Rows per page. Defaults to 25 and clamps at 100. With include_text, defaults to 10 and clamps at 25.',
      ),
  }),
  output,
  enrichment: pageContext,
  enrichmentTrailer: pageTrailer,
  async handler(input, ctx) {
    const limit = Math.min(
      input.limit ?? (input.include_text ? 10 : 25),
      input.include_text ? 25 : 100,
    );
    const stage = input.stage === 'seance' ? 'séance' : input.stage;
    const selectors = {
      ...input,
      stage,
    };
    const result = await dispatchSearch(
      { family: 'amendments', input: { ...selectors, limit } },
      ctx.signal,
    );
    ctx.enrich(
      searchContext(
        { ...selectors, ...result.applied },
        limit,
        result,
        input.group && input.chamber !== 'assemblee'
          ? 'Try a text ID instead of a dossier, broaden the filing dates or consult frparl_list_reference amendment_fates. For Sénat filings, try the published AMELI group code or a matching roster code from frparl_list_reference with topic groups.'
          : 'Try a text ID instead of a dossier, broaden the filing dates or consult frparl_list_reference amendment_fates.',
      ),
    );
    return output.parse(result);
  },
  format: render,
});
