/** @fileoverview SQL projections and grouping for the filtered amendment search. */

import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { amendmentGroupRoutes, canonicalAmendmentGroup } from '../senat/amendment-groups.js';
import { fallenAmendmentLabel } from './amendment-fates.js';

/** Public facet dimensions, also used as trusted SQLite column names. */
export const amendmentFacets = ['chamber', 'stage', 'group_code', 'article', 'fate'] as const;
export type AmendmentFacet = (typeof amendmentFacets)[number];
export type AmendmentFacetCounts = Partial<
  Record<AmendmentFacet, { value: string | null; count: number }[]>
>;

/** Supply a narrow projection and partition each requested dimension over the same match set. */
export function amendmentFacetQuery(
  db: SqliteHandle,
  facets: AmendmentFacet[],
  includesSenat: boolean,
): { prefix: string; projection: string; summaries: string; args: SqlValue[] } {
  const dimensions = [...new Set(facets)];
  const routes =
    dimensions.includes('group_code') && includesSenat ? amendmentGroupRoutes(db) : undefined;
  const args: SqlValue[] = [...(routes?.args ?? [])];
  const columns = dimensions.map((dimension) => {
    if (dimension === 'group_code' && routes)
      return `${canonicalAmendmentGroup('a', 'group_routes')} AS group_code`;
    if (dimension === 'fate') {
      args.push(fallenAmendmentLabel);
      return "CASE WHEN a.fate IS NULL AND a.raw_fate=? THEN 'fell' ELSE a.fate END AS fate";
    }
    return `a.${dimension}`;
  });
  return {
    prefix: routes ? `group_routes AS (${routes.sql}),` : '',
    projection: columns.length ? `,${columns.join(',')}` : '',
    summaries: dimensions
      .map(
        (dimension) =>
          `SELECT '${dimension}' AS dimension,${dimension} AS value,count(*) AS count FROM matched GROUP BY ${dimension}`,
      )
      .join(' UNION ALL '),
    args,
  };
}
