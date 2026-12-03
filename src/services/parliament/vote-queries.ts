/**
 * @fileoverview Search roll calls or a member's record and read published totals, corrections and positions.
 * @module services/parliament/vote-queries
 */

import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { voteAmendments } from '../senat/vote-amendment-links.js';
import { amendmentNumberKey, baseAmendmentNumber } from './amendment-number.js';
import { dossierId, invalid, linkedIds, memberId, voteId } from './identifiers.js';
import { type Data, Filters, labelMatches, page, readFamily, records, whereIn } from './queries.js';
import type { Chamber } from './source-contract.js';

interface VoteSearch {
  against_group?: boolean | undefined;
  amendment_number?: string | undefined;
  chamber?: Chamber | undefined;
  dossier_id?: string | undefined;
  from_date?: string | undefined;
  limit: number;
  member_id?: string | undefined;
  offset: number;
  outcome?: string | undefined;
  position?: string | undefined;
  query?: string | undefined;
  to_date?: string | undefined;
  type?: string | undefined;
}
const groupJoin = `LEFT JOIN vote_groups g ON g.vote_id=p.vote_id AND g.group_key=CASE WHEN p.chamber='senat' THEN p.group_code ELSE p.group_key END`;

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
      f.add(`v.dossier_id IN (${whereIn(ids)})`, ...ids);
    }
    if (applied.amendment_number)
      f.add(
        `v.chamber='senat' AND v.id IN (SELECT vote_id FROM vote_amendments WHERE (${amendmentNumberKey})=?)`,
        applied.amendment_number,
      );
    let from = 'votes v';
    let fields =
      "v.id,v.chamber,v.number,v.date,v.title,v.outcome,v.vote_type,v.dossier_id,v.vote_link,v.official_url,json_object('tallies',json_extract(v.detail,'$.tallies')) detail";
    if (applied.member_id) {
      const ids = linkedIds(db, 'member', applied.member_id);
      from += ` JOIN vote_positions p ON p.vote_id=v.id ${groupJoin}`;
      f.add(`p.member_id IN (${whereIn(ids)})`, ...ids);
      f.eq('p.position', input.position);
      if (input.against_group)
        f.add(
          `p.group_code IS NOT NULL
          AND p.position<>CASE p.chamber WHEN 'assemblee' THEN ${countedMajority} ELSE g.majority END
          AND (p.position<>'non_votant' OR NOT COALESCE(CASE p.chamber
            WHEN 'assemblee' THEN p.cause IN ('PAN','PSE','MG')
            WHEN 'senat' THEN json_extract(p.detail,'$.status_code') IN ('8','9','10','11')
              OR ${senatePresidentOnVoteDate}
          END,0))`,
          ...senatePresidentialTerms.flat(),
        );
      fields += `,p.member_id,p.position,p.delegation,p.cause,p.status,p.group_code,g.majority group_majority,g.provenance majority_provenance,
        CASE p.chamber WHEN 'assemblee' THEN ${countedMajority} END counted_majority`;
    }
    const result = page(db, fields, from, f, 'v.date DESC,v.id', input.offset, input.limit);
    if (applied.member_id) {
      for (const item of result.items) {
        if (item.chamber === 'senat') delete item.counted_majority;
      }
    }
    return { ...result, applied };
  });
}

function groupCodes(db: SqliteHandle, id: string, filter: string) {
  const rows = db
    .prepare<{
      group_code: string | null;
      group_key: string;
      label: string | null;
    }>(`SELECT g.group_code,g.group_key,coalesce(g.label,o.label,m.label) label FROM vote_groups g
    LEFT JOIN organs o ON o.id=g.group_code AND o.chamber=g.chamber LEFT JOIN (SELECT organ_id,min(label) label FROM memberships WHERE chamber='senat' AND kind='group' GROUP BY organ_id) m ON m.organ_id=g.group_code WHERE g.vote_id=?`)
    .all(id);
  return rows
    .filter((row) => labelMatches(filter, row.group_code, row.group_key, row.label))
    .map((row) => row.group_code ?? row.group_key);
}

export function getVote(
  value: string,
  input: {
    offset: number;
    positions_limit: number;
    position?: string | undefined;
    group?: string | undefined;
  },
) {
  const id = voteId(value);
  const chamber = id.startsWith('scr') ? 'senat' : 'assemblee';
  return readFamily('votes', chamber, (db) => {
    const vote = records(db, 'SELECT * FROM votes WHERE id=?', id)[0];
    if (!vote) return { found: false, vote: null };
    const f = new Filters();
    f.eq('p.vote_id', id);
    f.eq('p.position', input.position);
    if (input.group) {
      const codes = groupCodes(db, id, input.group);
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
    const positions = page(
      db,
      'p.*,m.name',
      'vote_positions p LEFT JOIN members m ON m.chamber=p.chamber AND m.id=p.member_id',
      f,
      'p.member_id',
      input.offset,
      input.positions_limit,
    );
    const result: Data = {
      ...vote,
      groups: records(
        db,
        `SELECT g.*${chamber === 'assemblee' ? `,${countedMajority} counted_majority` : ''} FROM vote_groups g WHERE g.vote_id=? ORDER BY g.group_key`,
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
    };
    return { found: true, vote: result };
  });
}
