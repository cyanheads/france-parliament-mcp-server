/**
 * @fileoverview Search roll calls or a member's record and read published totals, corrections and positions.
 * @module services/parliament/vote-queries
 */

import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { organCode } from '../assemblee/normalize-assemblee-member.js';
import { resolveSenatGroupAlias } from '../senat/amendment-groups.js';
import { voteAmendments } from '../senat/vote-amendment-links.js';
import { amendmentNumberKey, baseAmendmentNumber } from './amendment-number.js';
import { dossierId, invalid, linkedIds, memberId, voteId } from './identifiers.js';
import {
  type Data,
  Filters,
  hasTable,
  labelMatches,
  page,
  readFamily,
  record,
  records,
  requireLabelTokens,
  whereIn,
} from './queries.js';
import type { Chamber } from './source-contract.js';

interface VoteSearch {
  against_group?: boolean | undefined;
  amendment_number?: string | undefined;
  chamber?: Chamber | undefined;
  dossier_id?: string | undefined;
  from_date?: string | undefined;
  include_groups?: boolean | undefined;
  limit: number;
  member_id?: string | undefined;
  offset: number;
  outcome?: string | undefined;
  position?: string | undefined;
  query?: string | undefined;
  to_date?: string | undefined;
  type?: string | undefined;
}
const groupJoin = `LEFT JOIN vote_groups g ON g.chamber=p.chamber AND g.vote_id=p.vote_id AND g.group_key=CASE WHEN p.chamber='senat' THEN p.group_code ELSE p.group_key END`;

// Scalar max returns NULL for incomplete tallies. Strict comparison excludes ties and zero totals.
const countedMajority = `CASE
  WHEN g.pour>max(0,g.contre,g.abstention) THEN 'pour'
  WHEN g.contre>max(0,g.pour,g.abstention) THEN 'contre'
  WHEN g.abstention>max(0,g.pour,g.contre) THEN 'abstention'
END`;

/**
 * Matricules and inclusive terms overlapping DOSLEG roll-call coverage. Close the open term
 * when the Sénat elects a successor.
 * https://www.senat.fr/connaitre-le-senat/lhistoire-du-senat/dossiers-dhistoire/les-presidents-de-la-seconde-chambre-du-parlement/les-presidents-de-la-seconde-chambre-du-parlement.html
 */
const senatePresidentialTerms = [
  ['77058M', '1998-10-01', '2008-09-30'],
  ['86034E', '2008-10-01', '2011-09-30'],
  ['98006P', '2011-10-01', '2014-09-30'],
  ['86034E', '2014-10-01', null],
] as const;
const senatePresidentOnVoteDate = senatePresidentialTerms
  .map(() => '(p.member_id=? AND v.date BETWEEN ? AND COALESCE(?,v.date))')
  .join(' OR ');

const effectiveMajority = `CASE p.chamber WHEN 'assemblee' THEN ${countedMajority} ELSE g.majority END`;

const dissentEligibleCondition = `COALESCE(p.group_code,'')<>'NI'
  AND (COALESCE(p.position,'')<>'non_votant' OR NOT COALESCE(CASE p.chamber
    WHEN 'assemblee' THEN p.cause IN ('PAN','PSE','MG')
    WHEN 'senat' THEN json_extract(p.detail,'$.status_code') IN ('8','9','10','11')
      OR ${senatePresidentOnVoteDate}
  END,0))`;

const dissentComparableCondition = `p.group_code IS NOT NULL AND p.position IS NOT NULL AND (${effectiveMajority}) IS NOT NULL`;

interface DissentEvaluability {
  comparable_positions: number;
  not_comparable_positions: number;
}

function dissentEvaluability(
  db: SqliteHandle,
  from: string,
  filters: Filters,
): DissentEvaluability {
  const where = filters.sql
    ? `${filters.sql} AND (${dissentEligibleCondition})`
    : ` WHERE ${dissentEligibleCondition}`;
  const row = db
    .prepare<{ comparable: number | null; not_comparable: number | null }>(
      `SELECT
        COALESCE(SUM(CASE WHEN ${dissentComparableCondition} THEN 1 ELSE 0 END),0) comparable,
        COALESCE(SUM(CASE WHEN ${dissentComparableCondition} THEN 0 ELSE 1 END),0) not_comparable
      FROM ${from}${where}`,
    )
    .get(...filters.args, ...senatePresidentialTerms.flat());
  return {
    comparable_positions: row?.comparable ?? 0,
    not_comparable_positions: row?.not_comparable ?? 0,
  };
}

/** Explain unavailable or partial dissent comparisons when eligible positions lack a group majority. */
export function dissentEvaluabilityNotice(
  comparable: unknown,
  notComparable: unknown,
): string | undefined {
  if (typeof comparable !== 'number' || typeof notComparable !== 'number' || notComparable <= 0) {
    return undefined;
  }
  const notCompLabel = `${notComparable} eligible ${notComparable === 1 ? 'position' : 'positions'}`;
  if (comparable === 0) {
    return `Group dissent could not be evaluated: 0 comparable positions; ${notCompLabel} ${notComparable === 1 ? 'lacks' : 'lack'} a known group or group majority (such as anonymous Assemblée PO0 blocks, ties, incomplete tallies, or unresolved groups).`;
  }
  const compLabel = `${comparable} comparable ${comparable === 1 ? 'position' : 'positions'}`;
  return `Group dissent was evaluated on ${compLabel}; ${notCompLabel} could not be compared because of a missing group or group majority (such as anonymous Assemblée PO0 blocks, ties, incomplete tallies, or unresolved groups).`;
}

function filterAgainstGroup(filters: Filters): void {
  filters.add(
    `${dissentEligibleCondition}
    AND ${dissentComparableCondition}
    AND p.position<>(${effectiveMajority})`,
    ...senatePresidentialTerms.flat(),
  );
}

const voteGroupLabel = 'coalesce(g.label,o.label,m.label) label';
const voteGroupFields = `g.vote_id,g.group_key,g.chamber,g.group_code,${voteGroupLabel},g.majority,g.provenance,g.pour,g.contre,g.abstention,g.non_votant`;
const voteGroupLabelJoin = `LEFT JOIN organs o ON o.id=g.group_code AND o.chamber=g.chamber
  LEFT JOIN (SELECT organ_id,min(label) label FROM memberships WHERE chamber='senat' AND kind='group' GROUP BY organ_id) m ON g.chamber='senat' AND m.organ_id=g.group_code`;

function attachVoteGroups(db: SqliteHandle, items: Data[]): void {
  if (!items.length) return;
  const voteIds = [...new Set(items.map((item) => String(item.id)))];
  const rows = records(
    db,
    `SELECT ${voteGroupFields},CASE WHEN g.chamber='assemblee' THEN ${countedMajority} END counted_majority
    FROM vote_groups g ${voteGroupLabelJoin}
    WHERE g.vote_id IN (${whereIn(voteIds)}) ORDER BY g.vote_id,g.chamber,g.group_key`,
    ...voteIds,
  );
  const byVote = new Map<string, Data[]>();
  for (const { chamber, vote_id, ...group } of rows) {
    if (chamber === 'senat') delete group.counted_majority;
    const key = `${chamber}:${vote_id}`;
    const groups = byVote.get(key);
    if (groups) groups.push(group);
    else byVote.set(key, [group]);
  }
  for (const item of items) item.groups = byVote.get(`${item.chamber}:${item.id}`) ?? [];
}

/**
 * Flag whether each page row's roll call has a stored correction. On Assemblée rows of a member
 * search, also report the position in the correction naming that deputy beside the recorded one.
 * It stays absent when the stored entries cannot settle it: an entry naming no deputy, an entry
 * without a canonical position, or entries that disagree. Sénat corrections are free text.
 */
function attachCorrections(db: SqliteHandle, items: Data[], memberSearch: boolean): void {
  if (!items.length) return;
  const voteIds = [...new Set(items.map((item) => String(item.id)))];
  const rows = db
    .prepare<{
      chamber: string;
      vote_id: string;
      acteur_ref: string | null;
      position: string | null;
    }>(
      `SELECT chamber,vote_id,json_extract(detail,'$.acteurRef') acteur_ref,json_extract(detail,'$.position') position
      FROM vote_corrections WHERE vote_id IN (${whereIn(voteIds)})`,
    )
    .all(...voteIds);
  const corrected = new Set<string>();
  const unattributed = new Set<string>();
  const byDeputy = new Map<string, Set<string | null>>();
  for (const row of rows) {
    const vote = `${row.chamber}:${row.vote_id}`;
    corrected.add(vote);
    if (row.chamber !== 'assemblee') continue;
    if (row.acteur_ref === null) {
      unattributed.add(vote);
      continue;
    }
    const key = `${vote}:${row.acteur_ref}`;
    const positions = byDeputy.get(key);
    if (positions) positions.add(row.position);
    else byDeputy.set(key, new Set([row.position]));
  }
  for (const item of items) {
    const vote = `${item.chamber}:${item.id}`;
    item.has_corrections = corrected.has(vote);
    if (!memberSearch || item.chamber !== 'assemblee' || unattributed.has(vote)) continue;
    const positions = byDeputy.get(`${vote}:${item.member_id}`);
    if (!positions) item.corrected_position = null;
    else if (positions.size === 1) {
      const [position] = positions;
      if (position) item.corrected_position = position;
    }
  }
}

function attachDossierIds(db: SqliteHandle, items: Data[], hasVoteDossiers: boolean): void {
  if (!items.length) return;
  if (!hasVoteDossiers) {
    for (const item of items) {
      item.dossier_ids = typeof item.dossier_id === 'string' ? [item.dossier_id] : [];
    }
    return;
  }
  const voteIds = [
    ...new Set(items.flatMap((item) => (typeof item.id === 'string' ? [item.id] : []))),
  ];
  const byVote = new Map<string, string[]>();
  if (voteIds.length) {
    const links = db
      .prepare<{ chamber: string; vote_id: string; dossier_id: string }>(
        `SELECT chamber,vote_id,dossier_id FROM vote_dossiers WHERE vote_id IN (${whereIn(voteIds)}) ORDER BY vote_id,chamber,dossier_id`,
      )
      .all(...voteIds);
    for (const link of links) {
      const key = `${link.chamber}:${link.vote_id}`;
      const list = byVote.get(key);
      if (list) list.push(link.dossier_id);
      else byVote.set(key, [link.dossier_id]);
    }
  }
  for (const item of items) {
    const key = `${String(item.chamber)}:${String(item.id)}`;
    item.dossier_ids = byVote.get(key) ?? [];
  }
}

export function searchVotes(input: VoteSearch) {
  if ((input.position || input.against_group) && !input.member_id)
    invalid('member_id', 'Provide member_id to filter that member’s recorded positions.');
  if (
    (input.type && (input.chamber === 'senat' || input.amendment_number)) ||
    (input.amendment_number && input.chamber === 'assemblee')
  )
    invalid(
      'chamber',
      'Assemblée vote types and Sénat amendment numbers apply only to their respective chamber.',
    );
  const effectiveChamber = input.type
    ? 'assemblee'
    : input.amendment_number
      ? 'senat'
      : input.chamber;
  return readFamily('votes', effectiveChamber, (db) => {
    const hasVoteDossiers = hasTable(db, 'vote_dossiers');
    const applied = {
      chamber: effectiveChamber,
      member_id: input.member_id ? memberId(input.member_id) : undefined,
      dossier_id: input.dossier_id ? dossierId(db, input.dossier_id) : undefined,
      amendment_number: input.amendment_number
        ? baseAmendmentNumber(input.amendment_number)
        : undefined,
    };
    const f = new Filters();
    f.fts('votes', input.query, 'v.rowid');
    f.eq('v.chamber', input.chamber);
    f.eq('v.outcome', input.outcome);
    f.eq('v.vote_type', input.type);
    f.dates('v.date', input.from_date, input.to_date);
    if (applied.dossier_id) {
      const ids = linkedIds(db, 'dossier', applied.dossier_id);
      if (hasVoteDossiers) {
        f.add(
          `(v.chamber,v.id) IN (SELECT chamber,vote_id FROM vote_dossiers WHERE dossier_id IN (${whereIn(ids)}))`,
          ...ids,
        );
      } else {
        f.add(`v.dossier_id IN (${whereIn(ids)})`, ...ids);
      }
    }
    if (applied.amendment_number)
      f.add(
        `v.chamber='senat' AND v.id IN (SELECT vote_id FROM vote_amendments WHERE (${amendmentNumberKey})=?)`,
        applied.amendment_number,
      );
    let from = 'votes v';
    let fields =
      "v.id,v.chamber,v.number,v.date,v.title,v.outcome,v.vote_type,v.dossier_id,v.vote_link,v.official_url,json_object('tallies',json_extract(v.detail,'$.tallies')) detail";
    let evaluability: DissentEvaluability | undefined;
    if (applied.member_id) {
      const ids = linkedIds(db, 'member', applied.member_id);
      from += ` JOIN vote_positions p ON p.chamber=v.chamber AND p.vote_id=v.id ${groupJoin}`;
      f.add(`p.member_id IN (${whereIn(ids)})`, ...ids);
      f.eq('p.position', input.position);
      if (input.against_group) {
        evaluability = dissentEvaluability(db, from, f);
        filterAgainstGroup(f);
      }
      fields += `,p.member_id,p.position,p.delegation,p.cause,p.status,p.group_code,g.majority group_majority,g.provenance majority_provenance,
        CASE p.chamber WHEN 'assemblee' THEN ${countedMajority} END counted_majority`;
    }
    const result = page(db, fields, from, f, 'v.date DESC,v.id', input.offset, input.limit);
    attachDossierIds(db, result.items, hasVoteDossiers);
    if (input.include_groups) attachVoteGroups(db, result.items);
    attachCorrections(db, result.items, applied.member_id !== undefined);
    if (applied.member_id) {
      for (const item of result.items) {
        if (item.chamber === 'senat') delete item.counted_majority;
      }
    }
    return { ...result, ...(evaluability ?? {}), applied };
  });
}

function assembleePositionGroups(
  db: SqliteHandle,
  codes: readonly string[],
  voteDate: string | null,
): Map<string, { ids: string[]; labels: string[] }> {
  const wanted = new Set(codes);
  const byCode = new Map<string, { ids: string[]; labels: string[] }>();
  const candidates = db
    .prepare<{
      id: string;
      label: string | null;
      start_date: string | null;
      end_date: string | null;
      detail: string | null;
    }>(
      "SELECT id,label,start_date,end_date,detail FROM organs WHERE chamber='assemblee' AND kind='GP'",
    )
    .all()
    .map((row) => ({
      code: organCode(record(row)) ?? row.id,
      id: row.id,
      label: row.label,
      start_date: row.start_date,
      end_date: row.end_date,
    }))
    .filter((row) => wanted.has(row.code));
  const add = (code: string, id: string, label: string | null) => {
    const entry = byCode.get(code) ?? { ids: [], labels: [] };
    entry.ids.push(id);
    if (label) entry.labels.push(label);
    byCode.set(code, entry);
  };
  if (voteDate) {
    for (const row of candidates) {
      if (row.start_date && row.start_date > voteDate) continue;
      if (row.end_date && row.end_date < voteDate) continue;
      add(row.code, row.id, row.label);
    }
  }
  const matchedDated = new Set(byCode.keys());
  for (const row of candidates) {
    if (!matchedDated.has(row.code)) add(row.code, row.id, row.label);
  }
  return byCode;
}

function groupCodes(
  db: SqliteHandle,
  id: string,
  chamber: Chamber,
  voteDate: string | null,
  filter: string,
): string[] {
  const rows = db
    .prepare<{
      group_code: string | null;
      group_key: string;
      label: string | null;
    }>(`SELECT g.group_code,g.group_key,${voteGroupLabel} FROM vote_groups g
    ${voteGroupLabelJoin} WHERE g.vote_id=?`)
    .all(id);
  const alias = chamber === 'senat' ? resolveSenatGroupAlias(db, filter, voteDate) : null;
  const matched = new Set<string>();
  const seenGroupCodes = new Set<string>();
  for (const row of rows) {
    if (row.group_code) seenGroupCodes.add(row.group_code);
    if (
      labelMatches(filter, row.group_code, row.group_key, row.label) ||
      (alias !== null && row.group_code?.toUpperCase() === alias)
    ) {
      matched.add(row.group_code ?? row.group_key);
    }
  }
  const positionCodes = db
    .prepare<{ group_code: string }>(
      'SELECT DISTINCT group_code FROM vote_positions WHERE vote_id=? AND group_code IS NOT NULL',
    )
    .all(id)
    .map((row) => row.group_code)
    .filter((code) => !seenGroupCodes.has(code));
  if (positionCodes.length) {
    const assembleeMeta =
      chamber === 'assemblee' ? assembleePositionGroups(db, positionCodes, voteDate) : undefined;
    for (const code of positionCodes) {
      const meta = assembleeMeta?.get(code);
      if (
        labelMatches(filter, code, ...(meta?.ids ?? []), ...(meta?.labels ?? [])) ||
        (alias !== null && code.toUpperCase() === alias)
      ) {
        matched.add(code);
      }
    }
  }
  return [...matched];
}

export function getVote(
  value: string,
  input: {
    offset: number;
    positions_limit: number;
    position?: string | undefined;
    group?: string | undefined;
    against_group?: boolean | undefined;
  },
) {
  const id = voteId(value);
  const group = input.group?.trim() || undefined;
  requireLabelTokens(
    'group',
    group,
    'Supply a group code or label words from vote.groups or frparl_list_reference with topic groups, or omit group.',
  );
  const chamber = id.startsWith('scr') ? 'senat' : 'assemblee';
  return readFamily('votes', chamber, (db) => {
    const vote = records(db, 'SELECT * FROM votes WHERE id=?', id)[0];
    if (!vote) return { found: false, vote: null };
    const f = new Filters();
    f.eq('p.vote_id', id);
    f.eq('p.position', input.position);
    if (group) {
      const voteDate = typeof vote.date === 'string' ? vote.date : null;
      const codes = groupCodes(db, id, chamber, voteDate, group);
      if (!codes.length) f.add('0');
      else if (chamber === 'senat')
        f.add(`COALESCE(p.group_code,'unresolved') IN (${whereIn(codes)})`, ...codes);
      else
        f.add(
          `(p.group_code IN (${whereIn(codes)}) OR p.group_key IN (${whereIn(codes)}))`,
          ...codes,
          ...codes,
        );
    }
    let positionSource =
      'vote_positions p LEFT JOIN members m ON m.chamber=p.chamber AND m.id=p.member_id';
    let evaluability: DissentEvaluability | undefined;
    if (input.against_group) {
      positionSource += ` JOIN votes v ON v.chamber=p.chamber AND v.id=p.vote_id ${groupJoin}`;
      evaluability = dissentEvaluability(db, positionSource, f);
      filterAgainstGroup(f);
    }
    const positions = page(
      db,
      'p.*,m.name',
      positionSource,
      f,
      'p.member_id',
      input.offset,
      input.positions_limit,
    );
    const dossierIds = hasTable(db, 'vote_dossiers')
      ? db
          .prepare<{ dossier_id: string }>(
            'SELECT dossier_id FROM vote_dossiers WHERE chamber=? AND vote_id=? ORDER BY dossier_id',
          )
          .all(chamber, id)
          .map((row) => row.dossier_id)
      : typeof vote.dossier_id === 'string'
        ? [vote.dossier_id]
        : [];
    const result: Data = {
      ...vote,
      dossier_ids: dossierIds,
      groups: records(
        db,
        `SELECT ${voteGroupFields},g.detail${chamber === 'assemblee' ? `,${countedMajority} counted_majority` : ''}
        FROM vote_groups g ${voteGroupLabelJoin} WHERE g.vote_id=? ORDER BY g.group_key`,
        id,
      ),
      corrections: records(
        db,
        'SELECT * FROM vote_corrections WHERE vote_id=? ORDER BY ordinal',
        id,
      ),
      amendments: voteAmendments(db, id),
      positions: positions.items,
      positions_total: positions.total,
      next_offset: positions.next_offset,
      ...(evaluability ?? {}),
    };
    return { found: true, vote: result };
  });
}
