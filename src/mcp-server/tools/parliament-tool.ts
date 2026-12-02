/**
 * @fileoverview Shared query parameters, response schemas, and lossless rendering of source records.
 * @module mcp-server/tools/parliament-tool
 */
import { z } from '@cyanheads/mcp-ts-core';
import { markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';

export const readOnly = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
export const optionalText = (description: string) =>
  z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim() || undefined : value),
      z.string().optional(),
    )
    .describe(description);
export const chamber = z
  .enum(['assemblee', 'senat'])
  .optional()
  .describe('Restrict the search to one chamber. Omit to search both.');
export const query = optionalText(
  'French search words. Every word must match, ignoring case and accents.',
);
export const dates = {
  from_date: z.iso.date().optional().describe('First calendar date to include, YYYY-MM-DD.'),
  to_date: z.iso.date().optional().describe('Last calendar date to include, YYYY-MM-DD.'),
};
export const offset = z
  .int()
  .nonnegative()
  .default(0)
  .describe('Zero-based starting row. Use the next_offset returned by the previous call.');
export const pagination = {
  offset,
  limit: z
    .int()
    .positive()
    .optional()
    .describe('Rows per page. Defaults to 25. Larger requests are clamped to 100.'),
};
export const recordChamber = z.enum(['assemblee', 'senat']).describe('Publishing chamber.');
export const jsonRecord = z
  .record(z.string(), z.json())
  .describe(
    'Complete source-specific parliamentary fields, with published French text and official links.',
  );
const source = z
  .object({
    producer: z.string().describe('Chamber publishing this dataset.'),
    dataset_url: z.string().describe('Official dataset URL.'),
    last_updated: z.string().nullable().describe('Source update timestamp for the snapshot.'),
  })
  .describe('Attribution for one parliamentary dataset.');
export const credits = z
  .array(source)
  .describe('Official sources and their last-update timestamps.');
const coverage = z
  .array(
    z
      .object({
        chamber: z.string().describe('Publishing chamber.'),
        family: z.string().describe('Record family.'),
        stage: z.string().nullable().describe('Amendment stage when applicable.'),
        first_date: z.string().nullable().describe('Earliest observed date.'),
        last_date: z.string().nullable().describe('Latest observed date.'),
        records: z.number().describe('Rows in the observed family.'),
      })
      .describe('Coverage of one record family in one chamber.'),
  )
  .describe('Observed date ranges and record counts in this snapshot, by chamber and stage.');
export const provenance = {
  sources: credits,
  coverage,
  refresh_warnings: z
    .array(z.string())
    .describe(
      'Source refresh failures affecting this view. The last verified revision remains available.',
    ),
};
/** Wrap one documented row projection in the shared search response. */
export function pageOutput<T extends z.ZodType>(row: T) {
  return z.object({
    items: z.array(row).describe('Matching records in stable result order.'),
    total: z.int().describe('Matches across all pages of this query.'),
    next_offset: z.int().nullable().describe('Start the next page here. Null at the end.'),
    ...provenance,
  });
}
export const pageContext = {
  effective_limit: z.int().describe('Maximum rows applied to this page.'),
  selectors: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .describe('Normalized search selectors and pagination arguments.'),
  notices: z
    .array(z.string())
    .describe('Applied bounds, coverage limitations or recovery options for empty results.'),
};
/** Render the structured page context fields as JSON in the content[] trailer. */
export const pageTrailer = {
  selectors: { render: (value: unknown) => JSON.stringify(value) },
  notices: { render: (value: unknown) => JSON.stringify(value) },
};

export function searchContext(
  input: Record<string, string | number | boolean | undefined>,
  limit: number,
  result: {
    total: number;
    coverage: { first_date: string | null; last_date: string | null; chamber: string }[];
  },
  empty: string,
  extra?: string,
) {
  const notices: string[] = [];
  if (typeof input.limit === 'number' && input.limit > limit)
    notices.push(`Requested limit ${input.limit} was reduced to ${limit}.`);
  if (!result.total) notices.push(empty);
  if (result.total && typeof input.offset === 'number' && input.offset >= result.total)
    notices.push('The offset is past the last match. Start again at offset 0.');
  for (const c of result.coverage) {
    if (typeof input.from_date === 'string' && c.first_date && input.from_date < c.first_date)
      notices.push(`${c.chamber} coverage begins ${c.first_date}.`);
  }
  if (extra) notices.push(extra);
  const selectors: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) if (value !== undefined) selectors[key] = value;
  return { effective_limit: limit, selectors, notices: [...new Set(notices)] };
}

/** Fenced JSON keeps record boundaries and quoted text lossless. Also expose clickable official links to text-only clients. */
export function render(result: unknown) {
  const links = new Set<string>();
  function visit(value: unknown): void {
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
      const url = URL.parse(value);
      if (url && !url.username && !url.password && !/[\s<>]/u.test(value)) links.add(value);
    } else if (value && typeof value === 'object')
      for (const child of Object.values(value)) visit(child);
  }
  visit(result);
  const body = markdown().codeBlock(JSON.stringify(result), 'json').build();
  return [
    {
      type: 'text' as const,
      text: [body, ...[...links].map((url) => markdownLink(url, url))].join('\n'),
    },
  ];
}
