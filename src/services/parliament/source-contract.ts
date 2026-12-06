/**
 * @fileoverview Shared row and batch contract between chamber readers and the SQLite writer.
 * @module services/parliament/source-contract
 */
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';

export type Chamber = 'assemblee' | 'senat';
export type SourceId =
  | 'an-amo20'
  | 'an-dossiers'
  | 'an-scrutins'
  | 'an-amendements'
  | 'an-publication'
  | 'sn-general'
  | 'sn-histogroupes'
  | 'sn-coms'
  | 'sn-elusen'
  | 'sn-dosleg'
  | 'sn-ameli';

/** Ordered column names, shared by the validated inserts and serving queries. JSON detail fields carry published values with no filter or join role. */
export const columns = {
  members: [
    'id',
    'chamber',
    'name',
    'status',
    'group_code',
    'group_name',
    'department',
    'constituency',
    'first_date',
    'last_date',
    'senate_hint',
    'official_url',
    'detail',
  ],
  organs: ['id', 'chamber', 'label', 'kind', 'start_date', 'end_date', 'detail'],
  mandates: [
    'member_id',
    'mandate_id',
    'chamber',
    'kind',
    'organ_id',
    'start_date',
    'end_date',
    'detail',
  ],
  memberships: [
    'member_id',
    'membership_id',
    'chamber',
    'kind',
    'organ_id',
    'label',
    'role',
    'start_date',
    'end_date',
    'detail',
  ],
  dossiers: [
    'id',
    'chamber',
    'title',
    'slug',
    'legislature',
    'senate_hint',
    'assembly_hint',
    'origin',
    'procedure',
    'state',
    'last_date',
    'last_stage',
    'promulgation_date',
    'jo_number',
    'official_url',
    'detail',
  ],
  texts: [
    'id',
    'chamber',
    'dossier_id',
    'public_id',
    'number',
    'date',
    'title',
    'official_url',
    'detail',
  ],
  dossier_events: [
    'dossier_id',
    'event_id',
    'chamber',
    'parent_id',
    'ordinal',
    'code',
    'date',
    'label',
    'organ_id',
    'detail',
  ],
  dossier_event_texts: ['dossier_id', 'event_id', 'chamber', 'text_id', 'role'],
  votes: [
    'id',
    'chamber',
    'number',
    'date',
    'title',
    'outcome',
    'vote_type',
    'dossier_id',
    'vote_link',
    'official_url',
    'detail',
  ],
  vote_dossiers: ['vote_id', 'chamber', 'dossier_id', 'vote_link'],
  vote_positions: [
    'vote_id',
    'member_id',
    'chamber',
    'position',
    'group_key',
    'group_code',
    'delegation',
    'status',
    'seat',
    'cause',
    'detail',
  ],
  vote_groups: [
    'vote_id',
    'group_key',
    'chamber',
    'group_code',
    'label',
    'majority',
    'provenance',
    'pour',
    'contre',
    'abstention',
    'non_votant',
    'detail',
  ],
  vote_corrections: ['vote_id', 'chamber', 'ordinal', 'detail'],
  vote_amendments: ['vote_id', 'chamber', 'number', 'amendment_id'],
  amendments: [
    'id',
    'chamber',
    'number',
    'text_id',
    'public_text_id',
    'dossier_id',
    'article',
    'author_id',
    'author',
    'cosigner_count',
    'group_code',
    'filing_date',
    'stage',
    'fate',
    'raw_fate',
    'official_url',
    'dispositif',
    'expose',
    'search_text',
    'detail',
  ],
  amendment_signers: [
    'amendment_id',
    'chamber',
    'ordinal',
    'member_id',
    'name',
    'role',
    'group_code',
  ],
  amendment_relations: ['amendment_id', 'chamber', 'kind', 'related_id'],
  reference_values: ['chamber', 'topic', 'code', 'label', 'detail'],
} as const;

export type Table = keyof typeof columns;
export type SourceRow<T extends Table> = Partial<Record<(typeof columns)[T][number], SqlValue>>;
export type SourceBatch = {
  [T in Table]: { sourceId: SourceId; revision: string; table: T; rows: SourceRow<T>[] };
}[Table];

/** Import one downloaded source. Read earlier source tables through db and use TEMP tables for source-specific joins. */
export interface SourceInput {
  db: SqliteHandle;
  path: string;
  revision: string;
  signal: AbortSignal;
  skip(reason: string, count?: number): void;
  sourceId: SourceId;
}

/** Convert a typed row group into the writer's table-discriminated batch. */
export function batch<T extends Table>(
  input: Pick<SourceInput, 'sourceId' | 'revision'>,
  table: T,
  rows: SourceRow<T>[],
) {
  return { sourceId: input.sourceId, revision: input.revision, table, rows };
}
