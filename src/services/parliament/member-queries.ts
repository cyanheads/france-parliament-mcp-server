/**
 * @fileoverview Member search and parliamentary history joined by official identifiers.
 * @module services/parliament/member-queries
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { linkedIds, memberId } from './identifiers.js';
import {
  type Data,
  type DbRow,
  Filters,
  labelMatches,
  readFamily,
  record,
  records,
  whereIn,
} from './queries.js';
import {
  senateConstituencyCode,
  senateOverseasElectorateCode,
} from './senate-constituency-code.js';
import type { Chamber } from './source-contract.js';

interface MemberSearch {
  chamber?: Chamber | undefined;
  committee?: string | undefined;
  department?: string | undefined;
  group?: string | undefined;
  limit: number;
  offset: number;
  query?: string | undefined;
  status?: string | undefined;
}

/** Selector and ordering columns of a member summary; every column passes through to the response. */
type MemberRow = DbRow & {
  id: string;
  chamber: Chamber;
  name: string;
  status: string;
  group_code: string | null;
  group_name: string | null;
  department: string | null;
  department_code: string | null;
  constituency: string | null;
};

const byName = new Intl.Collator('fr', { sensitivity: 'base' });
const assembleeOverseasDepartmentCode = '099';

function normalizeDepartmentSelector(value: string): {
  assembleeCode: string;
  senatCode: string;
} {
  const upper = value.toUpperCase();
  if (/^[1-9]$/.test(upper)) {
    const padded = `0${upper}`;
    return { assembleeCode: padded, senatCode: padded };
  }
  if (upper === senateOverseasElectorateCode || upper === assembleeOverseasDepartmentCode) {
    return {
      assembleeCode: assembleeOverseasDepartmentCode,
      senatCode: senateOverseasElectorateCode,
    };
  }
  return { assembleeCode: upper, senatCode: upper };
}

function committeeMembers(db: SqliteHandle, query: string): Set<string> {
  const committeeRows = db
    .prepare<{
      member_id: string;
      organ_id: string | null;
      label: string | null;
    }>(`SELECT x.member_id,x.organ_id,x.label FROM memberships x JOIN members m ON m.id=x.member_id
    WHERE x.kind='committee' AND ((m.status='current' AND (x.end_date IS NULL OR x.end_date>=date('now'))) OR (m.status='former' AND (x.end_date IS NULL OR x.end_date>=m.last_date)))`)
    .all();
  return new Set(
    committeeRows
      .filter((row) => labelMatches(query, row.organ_id, row.label))
      .map((row) => row.member_id),
  );
}

export function searchMembers(input: MemberSearch) {
  return readFamily('members', input.chamber, (db) => {
    const f = new Filters();
    f.add("m.status IN ('current','former')");
    f.fts('members', input.query, 'm.rowid');
    f.eq('m.chamber', input.chamber);
    f.eq('m.status', input.status);
    const committees = input.committee ? committeeMembers(db, input.committee) : undefined;
    // Label selectors filter in JS, so ordering happens here rather than in SQL.
    const rows = db
      .prepare<MemberRow>(`SELECT m.id,m.chamber,m.name,m.group_code,m.group_name,m.department,m.constituency,m.first_date,m.last_date,m.status,m.official_url,
      json_extract(m.detail,'$.department_code') department_code,
      CASE WHEN m.chamber='senat' THEN b.an_id ELSE b.sn_id END other_id
      FROM members m LEFT JOIN member_bridge b ON b.an_id=m.id OR b.sn_id=m.id ${f.sql}`)
      .all(...f.args);
    const department = input.department?.trim();
    const departmentCodes = department ? normalizeDepartmentSelector(department) : undefined;
    const hits = rows.filter((row) => {
      if (committees && !committees.has(row.id)) return false;
      if (input.group && !labelMatches(input.group, row.group_code, row.group_name)) return false;
      if (!department || !departmentCodes) return true;
      if (row.chamber === 'assemblee') {
        return (
          labelMatches(department, row.department) ||
          row.department_code?.toUpperCase() === departmentCodes.assembleeCode
        );
      }
      return (
        labelMatches(department, row.department, row.constituency) ||
        senateConstituencyCode(row.constituency) === departmentCodes.senatCode
      );
    });
    hits.sort(
      (a, b) =>
        Number(b.status === 'current') - Number(a.status === 'current') ||
        byName.compare(a.name, b.name) ||
        a.id.localeCompare(b.id),
    );
    return {
      items: hits.slice(input.offset, input.offset + input.limit).map((row) => {
        if (row.chamber === 'assemblee') return record(row);
        const code = senateConstituencyCode(row.constituency);
        return record({
          ...row,
          department_code: code === senateOverseasElectorateCode ? null : code,
        });
      }),
      total: hits.length,
      next_offset: input.offset + input.limit < hits.length ? input.offset + input.limit : null,
    };
  });
}

/** Sections available independently for either chamber's member record. */
export const memberSections = [
  'identities',
  'mandates',
  'memberships',
  'recorded_positions',
] as const;
type MemberSection = (typeof memberSections)[number];

export function getMember(value: string, sections: readonly MemberSection[] = memberSections) {
  const id = memberId(value);
  return readFamily('members', undefined, (db) => {
    const ids = linkedIds(db, 'member', id);
    const list = whereIn(ids);
    const identities = sections.includes('identities')
      ? records(db, `SELECT * FROM members WHERE id IN (${list}) ORDER BY id=? DESC,id`, ...ids, id)
      : undefined;
    const found = identities
      ? identities.length > 0
      : db.prepare(`SELECT 1 FROM members WHERE id IN (${list}) LIMIT 1`).get(...ids);
    if (!found) return { found: false, member: null };

    const member: Data = { id };
    if (identities) member.identities = identities;
    if (sections.includes('mandates'))
      member.mandates = records(
        db,
        `SELECT * FROM mandates WHERE member_id IN (${list}) ORDER BY start_date,end_date,mandate_id`,
        ...ids,
      );
    if (sections.includes('memberships'))
      member.memberships = records(
        db,
        `SELECT * FROM memberships WHERE member_id IN (${list}) ORDER BY start_date,kind,membership_id`,
        ...ids,
      );
    if (sections.includes('recorded_positions'))
      member.recorded_positions = records(
        db,
        `SELECT chamber,count(*) positions FROM vote_positions WHERE member_id IN (${list}) GROUP BY chamber ORDER BY chamber`,
        ...ids,
      );
    return { found: true, member };
  });
}
