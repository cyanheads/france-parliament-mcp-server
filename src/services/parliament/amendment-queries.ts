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
import { fallenAmendmentLabel, recoverFallenFate } from './amendment-fates.js';
import {
  amendmentNumberKey,
  amendmentNumberKeySql,
  baseAmendmentNumber,
} from './amendment-number.js';
import { assembleeAmendmentLookup } from './assemblee-amendment-lookup.js';
import {
  amendmentId,
  dossierId,
  identifierGuide,
  invalid,
  invalidIdentifier,
  linkedIds,
  memberId,
  sessionStart,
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
import { senatRevisionSql } from './schema.js';
import type { Chamber } from './source-contract.js';
import { tokens } from './text.js';

interface AmendmentSearch {
  article?: string | undefined;
  author_id?: string | undefined;
  chamber?: Chamber | undefined;
  dossier_id?: string | undefined;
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
export function searchAmendments(input: AmendmentSearch) {
  if (Boolean(input.session) !== Boolean(input.text_number) || (input.text_id && input.session))
    invalid('text_id', 'Select a text with its ID or with both Sénat session and text_number.');
  if (input.text_number && !/^\d+$/.test(input.text_number))
    invalid('text_number', 'Use the Sénat text number without its session.');
  const session = input.session ? sessionStart(input.session) : undefined;
  let textId = session ? `senat:${session}:${input.text_number}` : input.text_id;
  if (textId && !/^(?:senat:\d{4}:\d+|[A-Z]+[A-Z0-9]*\d[A-Z0-9-]*)$/i.test(textId))
    invalidIdentifier('text_id', 'Provide an Assemblée document UID or senat:YYYY:number.');
  if (textId)
    textId = textId.toLowerCase().startsWith('senat:')
      ? textId.toLowerCase()
      : textId.toUpperCase();
  return readFamily('amendments', input.chamber, (db) => {
    const applied = {
      text_id: textId,
      session,
      number: input.number ? baseAmendmentNumber(input.number) : undefined,
      author_id: input.author_id ? memberId(input.author_id) : undefined,
      dossier_id: input.dossier_id ? dossierId(db, input.dossier_id) : undefined,
    };
    const f = new Filters();
    f.fts('amendments', input.query, 'a.rowid');
    f.eq('a.chamber', input.chamber);
    if (input.chamber !== 'assemblee') {
      if (hasTable(db, 'superseded_amendments')) {
        f.add(
          input.chamber === 'senat'
            ? 'NOT EXISTS (SELECT 1 FROM superseded_amendments s WHERE s.id=a.id)'
            : "(a.chamber<>'senat' OR NOT EXISTS (SELECT 1 FROM superseded_amendments s WHERE s.id=a.id))",
        );
      } else {
        const rowRev = senatRevisionSql('a');
        const peerRev = senatRevisionSql('peer');
        f.add(
          `(a.chamber<>'senat' OR a.text_id IS NULL OR a.text_id='' OR a.number IS NULL OR trim(a.number)='' OR ${rowRev} IS NULL OR NOT EXISTS (
            SELECT 1 FROM amendments peer
            WHERE peer.chamber='senat' AND peer.text_id=a.text_id
              AND peer.number IS NOT NULL AND trim(peer.number)<>''
              AND (${amendmentNumberKeySql('peer.number')})=(${amendmentNumberKeySql('a.number')})
              AND ${peerRev}>${rowRev}
          ))`,
        );
      }
    }
    f.eq('a.public_text_id', textId);
    f.eq(`(${amendmentNumberKey})`, applied.number);
    f.eq('a.stage', input.stage);
    if (input.fate === 'fell')
      f.add("(a.fate='fell' OR (a.fate IS NULL AND a.raw_fate=?))", fallenAmendmentLabel);
    else f.eq('a.fate', input.fate);
    f.dates('a.filing_date', input.from_date, input.to_date);
    const hasGroupAliases = input.group
      ? filterAmendmentGroups(db, f, input.group, input.chamber, textId)
      : false;
    if (input.article) {
      const terms = tokens(input.article);
      if (!terms.length) invalid('article', 'Provide a division name or article number.');
      f.add(
        'a.rowid IN (SELECT rowid FROM amendment_articles WHERE amendment_articles MATCH ?)',
        terms.map((x) => `"${x}"`).join(' AND '),
      );
    }
    if (applied.author_id) {
      const ids = linkedIds(db, 'member', applied.author_id);
      f.add(
        `a.id IN (SELECT amendment_id FROM amendment_signers WHERE member_id IN (${whereIn(ids)}) UNION SELECT id FROM amendments WHERE author_id IN (${whereIn(ids)}))`,
        ...ids,
        ...ids,
      );
    }
    if (applied.dossier_id) {
      const ids = linkedIds(db, 'dossier', applied.dossier_id);
      f.add(`a.dossier_id IN (${whereIn(ids)})`, ...ids);
    }
    const fields =
      'id,chamber,number,text_id,public_text_id,dossier_id,article,author_id,author,cosigner_count,group_code,filing_date,stage,fate,raw_fate,official_url' +
      (input.include_text ? ',dispositif,expose' : '');
    // Page narrow keys first so SQLite never sorts the dispositif and exposé of skipped rows.
    const order = 'filing_date DESC,id';
    const keys =
      applied.number !== undefined || hasGroupAliases
        ? amendmentSelectorPage(db, f, input.offset, input.limit)
        : page(db, 'a.rowid AS row_id', 'amendments a', f, order, input.offset, input.limit);
    const ids = keys.items.map((row) => Number(row.row_id));
    const items = ids.length
      ? records(
          db,
          `SELECT ${fields} FROM amendments WHERE rowid IN (${whereIn(ids)}) ORDER BY ${order}`,
          ...ids,
        ).map((item) => recoverFallenFate(item, item.raw_fate))
      : [];
    return { items, total: keys.total, next_offset: keys.next_offset, applied };
  });
}

function amendmentSelectorPage(db: SqliteHandle, filters: Filters, offset: number, limit: number) {
  // Count and select from the same narrow match set, including on older snapshots without an index.
  const rows = db
    .prepare<{ row_id: number | null; total: number }>(`
    WITH matched AS MATERIALIZED (
      SELECT a.rowid AS row_id,filing_date,id FROM amendments a${filters.sql}
    ), selected AS (
      SELECT * FROM matched ORDER BY filing_date DESC,id LIMIT ? OFFSET ?
    ), totals AS (SELECT count(*) AS total FROM matched)
    SELECT selected.row_id,totals.total FROM totals LEFT JOIN selected ON 1
    ORDER BY selected.filing_date DESC,selected.id
  `)
    .all(...filters.args, limit, offset);
  const total = rows[0]?.total;
  if (total === undefined) throw new Error('Missing SQLite count result.');
  const items = rows.filter((row) => row.row_id !== null);
  return {
    items,
    total,
    next_offset: offset + items.length < total ? offset + items.length : null,
  };
}

function lookup(db: SqliteHandle, id: string): Data | null {
  const amendment = records(db, 'SELECT * FROM amendments WHERE id=?', id)[0];
  if (!amendment) return null;
  return {
    ...recoverFallenFate(amendment, amendment.raw_fate),
    signers: records(
      db,
      'SELECT * FROM amendment_signers WHERE amendment_id=? ORDER BY ordinal',
      id,
    ),
    relations: records(
      db,
      'SELECT kind,related_id FROM amendment_relations WHERE amendment_id=? ORDER BY kind,related_id',
      id,
    ),
    votes: amendmentVotes(db, id),
  };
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
): Data | null {
  try {
    const result = normalizeAssembleeAmendment(
      live.amendment,
      { sourceId: 'an-publication', revision: live.publishedAt ?? '' },
      references,
    );
    const amendment = result.find((b) => b.table === 'amendments')?.rows[0];
    if (!amendment || amendment.id !== id) return null;
    return {
      ...record(amendment as DbRow),
      signers: result
        .filter((b) => b.table === 'amendment_signers')
        .flatMap((b) => b.rows.map((r) => record(r as DbRow))),
      relations: result
        .filter((b) => b.table === 'amendment_relations')
        .flatMap((b) => b.rows.map((r) => record(r as DbRow))),
      votes: [],
      source: {
        producer: 'Assemblée nationale',
        dataset_url: `https://www.assemblee-nationale.fr/dyn/opendata/${id}.json`,
        last_updated: live.lastModified ?? live.publishedAt,
      },
    };
  } catch {
    return null; // The official endpoint may return an unexpected payload.
  }
}

export async function getAmendments(values: string[], signal: AbortSignal) {
  signal.throwIfAborted();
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
    rows: ids.map((id) => lookup(db, id)),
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
        lookup(db, id) ??
        (live?.status === 'found' ? normalizeLive(id, live.publication, references) : null);
      if (row) items.push(row);
      else if (id.startsWith('senat:') || live?.status === 'not_found') not_found.push(id);
      else failures.push({ id, reason: 'live_amendment_unavailable' });
    }
    return { items, not_found, failures, invalid: malformed, remaining_ids };
  });
  signal.throwIfAborted();
  return result;
}
