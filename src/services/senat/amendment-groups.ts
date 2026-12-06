/** @fileoverview Resolve verified AMELI and roster group codes against dated filing labels. */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { type Filters, hasTable, whereIn } from '../parliament/queries.js';
import type { Chamber } from '../parliament/source-contract.js';

// Candidate pairs from the published AMELI and ODSEN groups. Codes can be reused,
// so the filing label and contemporaneous roster still have to agree.
const codePairs = [
  ['UMP', 'REPUBLICAINS'],
  ['UC', 'UCI'],
  ['CRC', 'CRCE'],
  ['LREM', 'LAREM'],
] as const;

interface GroupSpan {
  end: string;
  label: string;
  start: string;
}

function deriveGroupSpans(db: SqliteHandle, rosterCode: string): GroupSpan[] {
  return db
    .prepare<GroupSpan>(`
    WITH memberships_by_label AS MATERIALIZED (
      SELECT DISTINCT lower(trim(label)) AS label,upper(organ_id) AS code,
        coalesce(start_date,'0001-01-01') AS start,
        coalesce(date(end_date,'+1 day'),'9999-12-31') AS end
      FROM memberships WHERE chamber='senat' AND kind='group' AND label IS NOT NULL
    ), labels AS (
      SELECT DISTINCT label FROM memberships_by_label WHERE code=?
    ), changes AS (
      SELECT label,start AS day FROM memberships_by_label WHERE label IN labels
      UNION
      SELECT label,end FROM memberships_by_label WHERE label IN labels
    ), spans AS (
      SELECT label,day AS start,lead(day) OVER (PARTITION BY label ORDER BY day) AS end FROM changes
    ), accepted AS (
      SELECT label,start,end FROM spans s WHERE end IS NOT NULL AND (
        SELECT min(g.code) FROM memberships_by_label g
        WHERE g.label=s.label AND g.start<=s.start AND s.start<g.end
        HAVING count(DISTINCT g.code)=1
      )=?
    ), gaps AS (
      SELECT *, lag(end) OVER (PARTITION BY label ORDER BY start) IS NOT start AS begins
      FROM accepted
    ), runs AS (
      SELECT *, sum(begins) OVER (PARTITION BY label ORDER BY start) AS run FROM gaps
    )
    SELECT label,min(start) AS start,max(end) AS end FROM runs GROUP BY label,run
  `)
    .all(rosterCode, rosterCode);
}

const amendmentGroupLabel = "lower(trim(json_extract(detail,'$.group_name')))";

/** Install an index for filing attributions and persist the roster's unambiguous dated labels. */
export function initializeAmendmentGroupAliases(db: SqliteHandle): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS amendments_by_group_label_date
      ON amendments(group_code,(${amendmentGroupLabel}),filing_date)
      WHERE chamber='senat' AND group_code IS NOT NULL;
    CREATE TABLE IF NOT EXISTS amendment_group_spans(
      code TEXT NOT NULL,label TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,
      PRIMARY KEY(code,label,start)
    ) WITHOUT ROWID;
  `);
  rebuildAmendmentGroupSpans(db);
}

/** Refresh group windows after a full ingest, once the roster memberships are in place. */
export function rebuildAmendmentGroupSpans(db: SqliteHandle): void {
  db.exec('DELETE FROM amendment_group_spans');
  const insert = db.prepare('INSERT INTO amendment_group_spans VALUES (?,?,?,?)');
  for (const [code] of codePairs) {
    for (const { label, start, end } of deriveGroupSpans(db, code))
      insert.run(code, label, start, end);
  }
}

/** Resolve a Sénat AMELI alias code to its roster group code when verified on the given date. */
export function resolveSenatGroupAlias(
  db: SqliteHandle,
  input: string,
  onDate: string | null,
): string | null {
  if (!onDate) return null;
  const key = input.trim().toUpperCase();
  const pair = codePairs.find(([, ameli]) => ameli === key);
  if (!pair) return null;
  const [rosterCode] = pair;
  if (hasTable(db, 'amendment_group_spans')) {
    return db
      .prepare('SELECT 1 FROM amendment_group_spans WHERE code=? AND start<=? AND ?<end LIMIT 1')
      .get(rosterCode, onDate, onDate)
      ? rosterCode
      : null;
  }
  return deriveGroupSpans(db, rosterCode).some((span) => onDate >= span.start && onDate < span.end)
    ? rosterCode
    : null;
}

/** Preserve exact codes across chambers and match verified Sénat aliases before pagination. */
export function filterAmendmentGroups(
  db: SqliteHandle,
  filters: Filters,
  input: string,
  chamber: Chamber | undefined,
  textId: string | undefined,
): boolean {
  // The existing binary index can enumerate spellings without reading amendment payloads.
  const codes = db
    .prepare<{ group_code: string }>(
      'SELECT DISTINCT group_code FROM amendments WHERE group_code IS NOT NULL',
    )
    .all()
    .map((row) => row.group_code);
  const key = input.toUpperCase();
  const exact = codes.filter((code) => code.toUpperCase() === key);
  const pair =
    chamber === 'assemblee'
      ? undefined
      : codePairs.find((item) => item.some((code) => code === key));
  const aliases = pair
    ? codes.filter(
        (code) => code.toUpperCase() !== key && pair.some((value) => value === code.toUpperCase()),
      )
    : [];
  const exactClause = exact.length ? `a.group_code IN (${whereIn(exact)})` : '0';
  if (!pair || !aliases.length) {
    filters.add(exactClause, ...exact);
    return false;
  }
  if (hasTable(db, 'amendment_group_spans')) {
    // Unary + removes the span column's affinity so SQLite can constrain the indexed label expression.
    filters.add(
      `(${exactClause} OR a.rowid IN (
      SELECT candidate.rowid FROM amendment_group_spans s
      CROSS JOIN amendments candidate ${textId ? '' : 'INDEXED BY amendments_by_group_label_date'}
      WHERE s.code=? AND candidate.chamber='senat' AND candidate.group_code IN (${whereIn(aliases)})
        AND ${amendmentGroupLabel} = +s.label
        AND candidate.filing_date>=s.start AND candidate.filing_date<s.end
        ${textId ? 'AND candidate.public_text_id=?' : ''}
    ))`,
      ...exact,
      pair[0],
      ...aliases,
      ...(textId ? [textId] : []),
    );
    return true;
  }
  const spans = deriveGroupSpans(db, pair[0]);
  if (!spans.length) {
    filters.add(exactClause, ...exact);
    return false;
  }
  // Expose the candidate codes as a separate indexable constraint on both branches.
  const candidates = [...exact, ...aliases];
  filters.add(`a.group_code IN (${whereIn(candidates)})`, ...candidates);
  filters.add(
    `(${exactClause} OR (a.chamber='senat' AND EXISTS (
    SELECT 1 FROM json_each(?) s
    WHERE json_extract(s.value,'$.label')=lower(trim(json_extract(a.detail,'$.group_name')))
      AND a.filing_date>=json_extract(s.value,'$.start')
      AND a.filing_date<json_extract(s.value,'$.end')
  )))`,
    ...exact,
    JSON.stringify(spans),
  );
  return true;
}
