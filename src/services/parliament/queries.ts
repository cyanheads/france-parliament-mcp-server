/**
 * @fileoverview Bound SQLite filters, snapshot provenance and stable pagination shared by parliamentary searches.
 * @module services/parliament/queries
 */
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { withSnapshot } from '../mirror/catalog.js';
import {
  type DossierActivityProjection,
  dossierActivity,
  dossierCoverage,
} from './dossier-activity.js';
import { invalid } from './identifiers.js';
import type { Chamber, SourceId } from './source-contract.js';
import { tokens } from './text.js';

export type Data = Record<string, z.core.util.JSONType>;
export type DbRow = Record<string, SqlValue>;
export type Family = 'members' | 'dossiers' | 'votes' | 'amendments';
const detailSchema = z.record(z.string(), z.json());

/** Decode the server-written detail envelope and hide ingestion metadata from record payloads. */
export function record(row: DbRow): Data {
  const {
    detail,
    source_id: _source,
    revision: _rev,
    key: _key,
    search_text: _search,
    ...fields
  } = row;
  const extra = typeof detail === 'string' ? detailSchema.parse(JSON.parse(detail)) : {};
  return { ...extra, ...fields };
}

export function records(db: SqliteHandle, sql: string, ...args: SqlValue[]): Data[] {
  return db
    .prepare<DbRow>(sql)
    .all(...args)
    .map(record);
}

export function whereIn(values: readonly SqlValue[]): string {
  return values.map(() => '?').join(',');
}

/** Check whether an optional migration table exists on the pinned snapshot. */
export function hasTable(db: SqliteHandle, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

export class Filters {
  private readonly conditions: string[] = [];
  readonly args: SqlValue[] = [];
  add(clause: string, ...args: SqlValue[]) {
    this.conditions.push(clause);
    this.args.push(...args);
  }
  eq(column: string, value: SqlValue | undefined) {
    if (value !== undefined && value !== null) this.add(`${column}=?`, value);
  }
  dates(column: string, from: string | undefined, to: string | undefined) {
    if (from && to && from > to) invalid('from_date', 'from_date must be on or before to_date.');
    if (from) this.add(`${column}>=?`, from);
    if (to) this.add(`${column}<=?`, to);
  }
  fts(table: string, query: string | undefined, rowid: string) {
    if (!query) return;
    const words = tokens(query);
    if (!words.length) invalid('query', 'Use at least one searchable word.');
    this.add(
      `${rowid} IN (SELECT rowid FROM ${table}_fts WHERE ${table}_fts MATCH ?)`,
      words.map((word) => `"${word}"`).join(' AND '),
    );
  }
  get sql() {
    return this.conditions.length ? ` WHERE ${this.conditions.join(' AND ')}` : '';
  }
}

export function page(
  db: SqliteHandle,
  columns: string,
  from: string,
  filters: Filters,
  order: string,
  offset: number,
  limit: number,
  fromArgs: readonly SqlValue[] = [],
) {
  const selection = from + filters.sql;
  const args = [...fromArgs, ...filters.args];
  const total = db
    .prepare<{ total: number }>(`SELECT count(*) total FROM ${selection}`)
    .get(...args)?.total;
  if (total === undefined) throw new Error('Missing SQLite count result.');
  const items = records(
    db,
    `SELECT ${columns} FROM ${selection} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  );
  return {
    items,
    total,
    next_offset: offset + items.length < total ? offset + items.length : null,
  };
}

const sourceFamilies: Record<Family, readonly SourceId[]> = {
  members: [
    'an-amo20',
    'sn-general',
    'sn-histogroupes',
    'sn-coms',
    'sn-elusen',
    'an-scrutins',
    'sn-dosleg',
  ],
  dossiers: ['an-dossiers', 'sn-dosleg', 'an-scrutins'],
  votes: ['an-scrutins', 'an-amo20', 'an-dossiers', 'sn-dosleg', 'sn-general', 'sn-histogroupes'],
  amendments: [
    'an-amendements',
    'an-publication',
    'an-dossiers',
    'an-amo20',
    'sn-ameli',
    'sn-dosleg',
    'sn-general',
  ],
};
export interface Credit {
  dataset_url: string;
  last_updated: string | null;
  producer: string;
}
export interface Coverage {
  chamber: string;
  family: string;
  first_date: string | null;
  last_date: string | null;
  records: number;
  stage: string | null;
}
export interface Provenance {
  coverage: Coverage[];
  refresh_warnings: string[];
  sources: Credit[];
}

/** Read rows and their source dates under the same generation selection. */
export async function readFamily<T>(
  family: Family,
  chamber: Chamber | undefined,
  read: (db: SqliteHandle, publishedAt: () => string, coverage: Coverage[]) => T,
): Promise<T & Provenance> {
  const ids = sourceFamilies[family].filter(
    (id) => !chamber || (chamber === 'assemblee' ? id.startsWith('an-') : id.startsWith('sn-')),
  );
  const result = await withSnapshot((db, _generation, sourceStatus, publishedAt) => {
    const sources = db
      .prepare<Credit>(
        `SELECT producer,dataset_url,coalesce(last_modified,published_at) last_updated FROM source_status WHERE source_id IN (${whereIn(ids)}) AND revision IS NOT NULL ORDER BY source_id`,
      )
      .all(...ids);
    const coverage = db
      .prepare<Coverage>(
        'SELECT * FROM coverage WHERE family=?' +
          (chamber ? ' AND chamber=?' : '') +
          ' ORDER BY chamber,stage',
      )
      .all(family, ...(chamber ? [chamber] : []));
    const refresh_warnings = sourceStatus()
      .filter((source) => source.last_error && ids.some((id) => id === source.source_id))
      .map(
        (source) =>
          `${source.source_id}: ${source.last_error}. Serving the last verified snapshot.`,
      );
    return { sources, coverage, refresh_warnings, ...read(db, publishedAt, coverage) };
  });
  if (result === null)
    throw serviceUnavailable('Initialize the parliamentary mirror before reading records.', {
      reason: 'mirror_not_ready',
      recovery: {
        hint: 'Run npx -y @cyanheads/france-parliament-mcp-server mirror:init, then check frparl_list_reference with topic data_status.',
      },
    });
  return result;
}

/** Read dossier data and observed coverage using a shared cutoff and correction set. */
export function readDossierFamily<T>(
  read: (db: SqliteHandle, activity: DossierActivityProjection) => T,
) {
  return readFamily('dossiers', undefined, (db, publishedAt, coverage) => {
    const activity = dossierActivity(db, publishedAt());
    return { ...read(db, activity), coverage: dossierCoverage(db, activity, coverage) };
  });
}

/** Codes match exactly; labels accept every complete folded token in any order. */
export function labelMatches(input: string, ...values: (string | null | undefined)[]): boolean {
  const terms = tokens(input);
  return (
    terms.length > 0 &&
    values.some(
      (value) =>
        value != null &&
        (value.toLowerCase() === input.toLowerCase() ||
          terms.every((term) => tokens(value).includes(term))),
    )
  );
}

/** Reject a non-blank label selector whose folded text contains no searchable alphanumeric tokens. */
export function requireLabelTokens(field: string, value: string | undefined, hint: string): void {
  if (value !== undefined && tokens(value).length === 0) {
    invalid(field, `Use at least one searchable word for ${field}.`, hint);
  }
}
