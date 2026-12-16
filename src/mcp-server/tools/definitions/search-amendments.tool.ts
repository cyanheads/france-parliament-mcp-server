/**
 * @fileoverview Find amendments by bill, text, author, division, stage, fate, or French words in the amendment. Use returned IDs with frparl_get_amendment to read the full record.
 * @module mcp-server/tools/definitions/search-amendments
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { amendmentFacets } from '../../../services/parliament/amendment-facets.js';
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

const facetDimension = z.enum(amendmentFacets);
const facetBucket = z
  .object({
    value: z.string().nullable().describe('Facet value. Null represents missing data.'),
    count: z.int().positive().describe('Matching filings in this bucket across all pages.'),
  })
  .describe('One bucket in a requested amendment facet.');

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
).extend({
  facets: z
    .partialRecord(facetDimension, z.array(facetBucket))
    .optional()
    .describe(
      'Requested dimensions over all filtered filings, ordered by descending count then value. Equal group codes combine across chambers. Sénat buckets use verified dated roster codes where possible and retain unresolved published codes. The group selector may match across buckets.',
    ),
});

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
      'Assemblée document UID of the form <letters>ANR<digit>… (such as PIONANR5L17BTC2915) or Sénat deposited/commission text ID senat:YYYY:<number> (leading zeros stripped). Not a dossier ID or signet, a Sénat text file name, an Assemblée SNR UID for a Sénat text, or a senat:tas: adopted text. Omit when using session and text_number.',
    ),
    session: optionalText(
      'Sénat deposit session start year or consecutive YYYY-YYYY. Pair with text_number.',
    ),
    text_number: optionalText(
      'Sénat text number (digits only; leading zeros stripped). Pair with session.',
    ),
    number: optionalText(
      'Exact published amendment number, ignoring case and rectification suffixes. Add text_id to narrow repeated numbers.',
    ),
    dossier_id: optionalText(
      'Assemblée DLR UID, Sénat dossier signet, or official dossier URL from frparl_search_dossiers (not a text, vote, member, or amendment ID).',
    ),
    author_id: optionalText(
      `${identifierGuide.member} Find IDs with frparl_search_members. Matches lead authors and cosigners across the member’s linked IDs in both chambers; narrow with author_role.`,
    ),
    author_role: z
      .enum(['lead', 'cosigner'])
      .optional()
      .describe(
        'With author_id, keep filings the member led (lead) or signed without leading (cosigner). Omit for both.',
      ),
    group: optionalText(
      'Political group code. Accepts literal published codes and verified dated Sénat aliases from AMELI and the roster. Historical identities with insufficient or conflicting evidence remain unresolved.',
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
    facets: z
      .array(facetDimension)
      .optional()
      .describe(
        'Count the complete filtered result by any of chamber, stage, group_code, article or fate. Pagination still applies only to items.',
      ),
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
    const { facets, ...parameters } = input;
    const selectors = {
      ...parameters,
      stage,
    };
    const result = await dispatchSearch(
      { family: 'amendments', input: { ...selectors, facets, limit } },
      ctx.signal,
    );
    const groupNotice =
      input.group && input.chamber !== 'assemblee'
        ? ' For Sénat filings, try the published AMELI group code or a roster code from frparl_list_reference with topic groups. Unverified historical group identities are only searchable by their literal code.'
        : '';
    const roleNotice = input.author_role
      ? ' Omit author_role to match filings the member led and those they cosigned.'
      : '';
    const emptyNotice = `Try a text ID instead of a dossier, broaden the filing dates or consult frparl_list_reference amendment_fates.${groupNotice}${roleNotice}`;
    const legacyGroups =
      'This legacy mirror resolves documented Sénat aliases. Other historical spellings stay unresolved until mirror:refresh or mirror:top-up.';
    const context = searchContext(
      { ...selectors, ...result.applied },
      limit,
      result,
      result.legacyGroups && !result.total ? `${emptyNotice} ${legacyGroups}` : emptyNotice,
      result.legacyRevisions
        ? 'This legacy mirror includes older Sénat revisions. Run mirror:refresh or mirror:top-up to restore latest-revision filtering.'
        : undefined,
    );
    if (result.legacyGroups && result.total) context.notices.push(legacyGroups);
    ctx.enrich(context);
    return output.parse(result);
  },
  format: render,
});
