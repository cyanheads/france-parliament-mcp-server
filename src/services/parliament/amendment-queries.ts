/**
 * @fileoverview Search amendment metadata and text, and resolve selected amendments from the mirror or official publication feed.
 * @module services/parliament/amendment-queries
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import {
  type AssembleeAmendmentLookup,
  normalizeAssembleeAmendment,
} from '../assemblee/normalize-assemblee-amendment.js';
import { readLiveAmendment } from '../mirror/publication-feed.js';
import { SourceHttpError } from '../mirror/source-files.js';
import { filterAmendmentGroups } from '../senat/amendment-groups.js';
import { amendmentVotes } from '../senat/vote-amendment-links.js';
import {
  type AmendmentFacet,
  type AmendmentFacetCounts,
  amendmentFacetQuery,
} from './amendment-facets.js';
import { fallenAmendmentLabel, recoverFallenFate } from './amendment-fates.js';
import { amendmentNumberKey, baseAmendmentNumber } from './amendment-number.js';
import { supersession } from './amendment-supersession.js';
import { amendmentText } from './amendment-text.js';
import { assembleeAmendmentLookup } from './assemblee-amendment-lookup.js';
import {
  amendmentId,
  dossierId,
  identifierGuide,
  invalid,
  invalidIdentifier,
  linkedIds,
  memberId,
  senatTextNumber,
  sessionStart,
  textId,
} from './identifiers.js';
import {
  type Data,
  type DbRow,
  Filters,
  hasTable,
  page,
  readFamily,
  record,
  records,
  whereIn,
} from './queries.js';
import type { Chamber } from './source-contract.js';
import { tokens } from './text.js';

interface AmendmentSearch {
  article?: string | undefined;
  author_id?: string | undefined;
  /** Narrows author_id to filings the member led, or signed without leading. */
  author_role?: 'lead' | 'cosigner' | undefined;
  chamber?: Chamber | undefined;
  dossier_id?: string | undefined;
  facets?: AmendmentFacet[] | undefined;
  fate?: string | undefined;
  from_date?: string | undefined;
  group?: string | undefined;
  include_text?: boolean | undefined;
  limit: number;
  number?: string | undefined;
  offset: number;
  query?: string | undefined;
  session?: string | undefined;
  stage?: string | undefined;
  text_id?: string | undefined;
  text_number?: string | undefined;
  to_date?: string | undefined;
}
const amendmentBaseColumns =
  'id,chamber,number,text_id,public_text_id,dossier_id,article,author_id,author,cosigner_count,group_code,filing_date,stage,fate,raw_fate,official_url';

export function searchAmendments(input: AmendmentSearch) {
  if (Boolean(input.session) !== Boolean(input.text_number) || (input.text_id && input.session))
    invalid('text_id', 'Select a text with its ID or with both Sénat session and text_number.');
  if (input.author_role && !input.author_id?.trim())
    invalid(
      'author_role',
      'author_role needs a member ID in author_id.',
      `Add author_id with the member's ID from frparl_search_members to keep the filings they ${input.author_role === 'lead' ? 'led' : 'cosigned'}, or omit author_role.`,
    );
  const textNumber = input.text_number ? senatTextNumber(input.text_number) : undefined;
  const session = input.session ? sessionStart(input.session) : undefined;
  const resolvedTextId =
    session && textNumber
      ? `senat:${session}:${textNumber}`
      : input.text_id
        ? textId(input.text_id)
        : undefined;
  return readFamily('amendments', input.chamber, (db) => {
    const applied = {
      text_id: resolvedTextId,
      session,
      text_number: textNumber,
      number: input.number ? baseAmendmentNumber(input.number) : undefined,
      author_id: input.author_id ? memberId(input.author_id) : undefined,
      dossier_id: input.dossier_id ? dossierId(db, input.dossier_id) : undefined,
    };
    const dossierIds = applied.dossier_id
      ? linkedIds(db, 'dossier', applied.dossier_id)
      : undefined;
    const f = new Filters();
    f.fts('amendments', input.query, 'a.rowid');
    f.eq('a.chamber', input.chamber);
    const includesSenat =
      input.chamber !== 'assemblee' && (!resolvedTextId || resolvedTextId.startsWith('senat:'));
    const hasSuperseded = includesSenat && hasTable(db, 'superseded_amendments');
    if (hasSuperseded) {
      f.add(
        input.chamber === 'senat'
          ? 'NOT EXISTS (SELECT 1 FROM superseded_amendments s WHERE s.id=a.id)'
          : "(a.chamber<>'senat' OR NOT EXISTS (SELECT 1 FROM superseded_amendments s WHERE s.id=a.id))",
      );
    }
    f.eq('a.public_text_id', resolvedTextId);
    f.eq(`(${amendmentNumberKey})`, applied.number);
    f.eq('a.stage', input.stage);
    if (input.fate === 'fell')
      f.add("(a.fate='fell' OR (a.fate IS NULL AND a.raw_fate=?))", fallenAmendmentLabel);
    else f.eq('a.fate', input.fate);
    f.dates('a.filing_date', input.from_date, input.to_date);
    const groupMatches = input.group
      ? filterAmendmentGroups(db, f, input.group, input.chamber, {
          textId: resolvedTextId,
          dossierIds,
          fromDate: input.from_date,
          toDate: input.to_date,
        })
      : null;
    if (input.article) {
      const terms = tokens(input.article);
      if (!terms.length) invalid('article', 'Provide a division name or article number.');
      f.add(
        'a.rowid IN (SELECT rowid FROM amendment_articles WHERE amendment_articles MATCH ?)',
        terms.map((x) => `"${x}"`).join(' AND '),
      );
    }
    if (applied.author_id) {
      // The role follows member IDs, not signer role labels, which differ by chamber.
      const ids = linkedIds(db, 'member', applied.author_id);
      const list = whereIn(ids);
      const signedBy = `SELECT amendment_id FROM amendment_signers WHERE member_id IN (${list})`;
      if (input.author_role === 'lead') f.add(`a.author_id IN (${list})`, ...ids);
      else if (input.author_role === 'cosigner')
        // A filing without author_id was never led by the member; NOT IN alone would drop it.
        f.add(
          `a.id IN (${signedBy}) AND (a.author_id IS NULL OR a.author_id NOT IN (${list}))`,
          ...ids,
          ...ids,
        );
      else
        f.add(
          `a.id IN (${signedBy} UNION SELECT id FROM amendments WHERE author_id IN (${list}))`,
          ...ids,
          ...ids,
        );
    }
    if (dossierIds) f.add(`a.dossier_id IN (${whereIn(dossierIds)})`, ...dossierIds);
    const fields = amendmentBaseColumns + (input.include_text ? ',dispositif,expose' : '');
    // Page narrow keys first so SQLite never sorts the dispositif and exposé of skipped rows.
    const order = 'filing_date DESC,id';
    const keys =
      applied.number !== undefined || groupMatches || input.facets?.length
        ? amendmentSelectorPage(db, f, input, includesSenat, groupMatches)
        : page(db, 'a.rowid AS row_id', 'amendments a', f, order, input.offset, input.limit);
    const ids = keys.items.map((row) => Number(row.row_id));
    const items = ids.length
      ? records(
          db,
          `SELECT ${fields} FROM amendments WHERE rowid IN (${whereIn(ids)}) ORDER BY ${order}`,
          ...ids,
        ).map((item) => amendmentText(recoverFallenFate(item, item.raw_fate)))
      : [];
    return {
      items,
      total: keys.total,
      next_offset: keys.next_offset,
      applied,
      ...('facets' in keys ? { facets: keys.facets } : undefined),
      legacyRevisions: includesSenat && !hasSuperseded,
      legacyGroups:
        includesSenat && (input.group || input.facets?.includes('group_code'))
          ? !hasTable(db, 'amendment_group_routes')
          : false,
    };
  });
}

function amendmentSelectorPage(
  db: SqliteHandle,
  filters: Filters,
  { offset, limit, facets }: AmendmentSearch,
  includesSenat: boolean,
  groupMatches: ReturnType<typeof filterAmendmentGroups>,
) {
  // Count and select from the same narrow match set, including on older snapshots without an index.
  const facetQuery = facets?.length ? amendmentFacetQuery(db, facets, includesSenat) : undefined;
  const rows = db
    .prepare<
      | { kind: 0; row_id: number | null; total: number }
      | { kind: 1; dimension: AmendmentFacet; value: string | null; count: number }
    >(`
    WITH ${groupMatches?.sql ?? ''} ${facetQuery?.prefix ?? ''} matched AS MATERIALIZED (
      SELECT a.rowid AS row_id,filing_date,id${facetQuery?.projection ?? ''} FROM amendments a${filters.sql}
    ), selected AS (
      SELECT row_id,filing_date,id FROM matched ORDER BY filing_date DESC,id LIMIT ? OFFSET ?
    ), totals AS (SELECT count(*) AS total FROM matched)
    SELECT 0 AS kind,selected.row_id,totals.total,selected.filing_date,selected.id,
      NULL AS dimension,NULL AS value,NULL AS count FROM totals LEFT JOIN selected ON 1
    ${facetQuery ? `UNION ALL SELECT 1,NULL,NULL,NULL,NULL,dimension,value,count FROM (${facetQuery.summaries})` : ''}
    ORDER BY kind,filing_date DESC,id,dimension,count DESC,value
  `)
    .all(
      ...(groupMatches?.args ?? []),
      ...(facetQuery?.args ?? []),
      ...filters.args,
      limit,
      offset,
    );
  const first = rows[0];
  if (first?.kind !== 0) throw new Error('Missing SQLite count result.');
  const total = first.total;
  const items = rows.flatMap((row) =>
    row.kind === 0 && row.row_id !== null ? [{ row_id: row.row_id }] : [],
  );
  const counts: AmendmentFacetCounts = {};
  if (facets?.length) {
    for (const dimension of facets) counts[dimension] = [];
    for (const row of rows) {
      if (row.kind === 1) counts[row.dimension]?.push({ value: row.value, count: row.count });
    }
  }
  return {
    items,
    total,
    next_offset: offset + items.length < total ? offset + items.length : null,
    ...(facetQuery ? { facets: counts } : undefined),
  };
}

/** Sections available independently for mirrored and live amendment detail. */
export const amendmentSections = ['text', 'signers', 'relations', 'votes', 'detail'] as const;
export type AmendmentSection = (typeof amendmentSections)[number];

function lookup(
  db: SqliteHandle,
  id: string,
  selected: ReadonlySet<AmendmentSection>,
): Data | null {
  const columns =
    amendmentBaseColumns +
    (selected.has('text') ? ',dispositif,expose' : '') +
    (selected.has('detail') ? ',detail' : '');
  const amendment = records(db, `SELECT ${columns} FROM amendments WHERE id=?`, id)[0];
  if (!amendment) return null;
  const recovered = recoverFallenFate(amendment, amendment.raw_fate);
  const item: Data = {
    ...(selected.has('text') ? amendmentText(recovered) : recovered),
    ...(amendment.chamber === 'senat' ? supersession(db, id) : undefined),
  };
  if (selected.has('signers'))
    item.signers = records(
      db,
      'SELECT * FROM amendment_signers WHERE amendment_id=? ORDER BY ordinal',
      id,
    );
  if (selected.has('relations'))
    item.relations = records(
      db,
      'SELECT kind,related_id FROM amendment_relations WHERE amendment_id=? ORDER BY kind,related_id',
      id,
    );
  if (selected.has('votes')) item.votes = amendmentVotes(db, id);
  return item;
}

const liveItemTimeoutMs = 4_000;
const liveBatchTimeoutMs = 15_000;
type LiveAmendment = Awaited<ReturnType<typeof readLiveAmendment>>;
type LiveResult = { status: 'found'; publication: LiveAmendment } | { status: 'not_found' };

async function fetchLiveAmendments(ids: Set<string>, signal: AbortSignal) {
  const results = new Map<string, LiveResult>();
  const batch = AbortSignal.any([signal, AbortSignal.timeout(liveBatchTimeoutMs)]);
  for (const id of ids) {
    signal.throwIfAborted();
    if (batch.aborted) break;
    const item = AbortSignal.any([batch, AbortSignal.timeout(liveItemTimeoutMs)]);
    try {
      const publication = await readLiveAmendment(id, item);
      item.throwIfAborted();
      results.set(id, { status: 'found', publication });
    } catch (error) {
      signal.throwIfAborted();
      if (!item.aborted && error instanceof SourceHttpError && [404, 410].includes(error.status))
        results.set(id, { status: 'not_found' });
    }
  }
  return results;
}

function normalizeLive(
  id: string,
  live: LiveAmendment,
  references: AssembleeAmendmentLookup,
  selected: ReadonlySet<AmendmentSection>,
): Data | null {
  try {
    const result = normalizeAssembleeAmendment(
      live.amendment,
      { sourceId: 'an-publication', revision: live.publishedAt ?? '' },
      references,
    );
    const amendment = result.find((b) => b.table === 'amendments')?.rows[0];
    if (!amendment || amendment.id !== id) return null;
    const row: DbRow = { ...amendment };
    if (!selected.has('text')) {
      delete row.dispositif;
      delete row.expose;
    }
    if (!selected.has('detail')) delete row.detail;
    const item: Data = selected.has('text') ? amendmentText(record(row)) : record(row);
    if (selected.has('signers'))
      item.signers = result
        .filter((b) => b.table === 'amendment_signers')
        .flatMap((b) => b.rows.map((r) => record(r as DbRow)));
    if (selected.has('relations'))
      item.relations = result
        .filter((b) => b.table === 'amendment_relations')
        .flatMap((b) => b.rows.map((r) => record(r as DbRow)));
    if (selected.has('votes')) item.votes = [];
    item.source = {
      producer: 'Assemblée nationale',
      dataset_url: `https://www.assemblee-nationale.fr/dyn/opendata/${id}.json`,
      last_updated: live.lastModified ?? live.publishedAt,
    };
    return item;
  } catch {
    return null; // The official endpoint may return an unexpected payload.
  }
}

export async function getAmendments(
  values: string[],
  signal: AbortSignal,
  sections: readonly AmendmentSection[] = amendmentSections,
) {
  signal.throwIfAborted();
  const selected = new Set(sections);
  const ids: string[] = [];
  const malformed: { id: string; reason: string }[] = [];
  for (const value of values.slice(0, 10)) {
    const id = amendmentId(value);
    if (id) ids.push(id);
    else malformed.push({ id: value, reason: identifierGuide.amendment });
  }
  const remaining_ids = values.slice(10);
  if (!ids.length && !remaining_ids.some(amendmentId))
    invalidIdentifier('ids', identifierGuide.amendment);
  const { rows, ...provenance } = await readFamily('amendments', undefined, (db) => ({
    rows: ids.map((id) => lookup(db, id, selected)),
  }));
  signal.throwIfAborted();
  const needLive = new Set(ids.filter((id, i) => !rows[i] && !id.startsWith('senat:')));
  if (!needLive.size)
    return {
      ...provenance,
      items: rows.filter((row) => row !== null),
      not_found: ids.filter((_, i) => !rows[i]),
      failures: [],
      invalid: malformed,
      remaining_ids,
    };

  const liveById = await fetchLiveAmendments(needLive, signal);
  // A refresh can promote while fetching. Re-read all IDs and resolve joins under one pin.
  const result = await readFamily('amendments', undefined, (db) => {
    signal.throwIfAborted();
    const references = assembleeAmendmentLookup(db);
    const items: Data[] = [];
    const not_found: string[] = [];
    const failures: { id: string; reason: string }[] = [];
    for (const id of ids) {
      const live = liveById.get(id);
      const row =
        lookup(db, id, selected) ??
        (live?.status === 'found'
          ? normalizeLive(id, live.publication, references, selected)
          : null);
      if (row) items.push(row);
      else if (id.startsWith('senat:') || live?.status === 'not_found') not_found.push(id);
      else failures.push({ id, reason: 'live_amendment_unavailable' });
    }
    return { items, not_found, failures, invalid: malformed, remaining_ids };
  });
  signal.throwIfAborted();
  return result;
}
