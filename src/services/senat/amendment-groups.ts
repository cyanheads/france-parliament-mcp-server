/** @fileoverview Resolve verified AMELI and roster group codes against dated filing labels. */
import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { Filters, hasTable, whereIn } from '../parliament/queries.js';
import type { Chamber } from '../parliament/source-contract.js';

// Candidate pairs from the published AMELI and ODSEN groups. Codes can be reused,
// so the filing label and contemporaneous roster still have to agree.
const voteCodePairs = [
  ['UMP', 'REPUBLICAINS'],
  ['UC', 'UCI'],
  ['CRC', 'CRCE'],
  ['LREM', 'LAREM'],
] as const;

// The current ODSEN label can appear on memberships older than the name itself.
// Dates here describe independently published names, bounded again by the roster.
const historicalLabels = [
  // Sénat composition 2008, 2011 and 2014: CRC before and after the CRC-SPG name.
  ['CRC', 'groupe CRC', '1992-10-02', '2008-11-27'],
  ['CRC', 'Groupe CRC-SPG', '2008-11-27', '2011-09-09'],
  ['CRC', 'groupe CRC', '2011-09-09', '2017-10-03'],
  // Sénat composition 2019–2020 and the October 2023 change to CRCE - Kanaky.
  ['CRC', 'groupe CRCE', '2017-10-03', '2023-10-03'],
  // Sénat report 2000–01 no. 307, composition 2012 and 2014, and the 10 June 2015 renaming.
  ['SOC', 'Groupe socialiste', '2001-10-01', '2011-10-05'],
  [
    'SOC',
    'Groupe Socialiste, Apparentés et Groupe Europe Écologie Les Verts rattaché',
    '2011-09-25',
    '2012-01-11',
  ],
  ['SOC', 'Groupe socialiste et apparentés', '2001-05-09', '2015-06-10'],
  // Sénat composition 2002 and the change to Les Républicains on 2 June 2015.
  ['UMP', 'Groupe UMP', '2002-12-10', '2015-06-02'],
  // Sénat composition 2002, 2005, 2008, 2011, 2012 and 2017, then September/October 2026.
  ['UC', 'groupe Union Centriste', '2001-10-01', '2005-01-13'],
  ['UC', 'Groupe UC - UDF', '2005-01-13', '2008-09-29'],
  ['UC', 'groupe Union Centriste', '2008-09-29', '2011-10-05'],
  ['UC', 'Groupe UCR', '2011-10-05', '2012-10-24'],
  ['UC', 'groupe UDI - UC', '2012-10-24', '2017-07-04'],
  ['UC', 'groupe Union Centriste', '2017-07-04', '2026-10-05'],
] as const;

// Known source forms support cheap read-only lookup before the next mirror migration.
const filingCodePairs = [
  ...voteCodePairs,
  ['CRC', 'CRCE20231003', '2017-10-03', '2023-10-03'],
  ['CRC', 'CRC-SPG', '2008-11-27', '2011-09-09'],
  ['SOC', 'SOC20150610', '2001-05-09', '2015-06-10'],
  ['SOC', 'SOC-OLD', '2001-10-01', '2011-10-05'],
  ['SOC', 'SOC-EELVr', '2011-09-25', '2012-01-11'],
  ['UC', 'UC-UDF', '2005-01-13', '2008-09-29'],
  ['UC', 'UCR', '2011-10-05', '2012-10-24'],
  ['UC', 'UDI-UC', '2012-10-24', '2017-07-04'],
  ['ECO', 'ECOLO', '2012-01-11', '2017-06-28'],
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

const amendmentGroupLabel = (column: string) =>
  `lower(trim(json_extract(${column},'$.group_name')))`;

/** Install an index for filing attributions and persist the roster's unambiguous dated labels. */
export function initializeAmendmentGroupAliases(db: SqliteHandle): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS amendments_by_group_label_date
      ON amendments(group_code,(${amendmentGroupLabel('detail')}),filing_date)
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
  for (const [code] of voteCodePairs) {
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
  const pair = voteCodePairs.find(([, ameli]) => ameli === key);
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

const normalizedRoutes = (observed = false) => `
  WITH normalized AS MATERIALIZED (
    SELECT DISTINCT upper(trim(organ_id)) AS code,lower(trim(label)) AS label,
      coalesce(start_date,'0001-01-01') AS start,
      coalesce(date(end_date,'+1 day'),'9999-12-31') AS end
    FROM memberships WHERE chamber='senat' AND kind='group' AND label IS NOT NULL
  ), historical AS (
    SELECT json_extract(value,'$[0]') AS code, lower(json_extract(value,'$[1]')) AS label,
      json_extract(value,'$[2]') AS start,json_extract(value,'$[3]') AS end
    FROM json_each(?)
  ), evidence AS MATERIALIZED (
    SELECT code,label,start,end FROM normalized
    UNION
    SELECT h.code,h.label,max(h.start,n.start),min(h.end,n.end)
    FROM historical h JOIN normalized n ON n.code=h.code AND n.start<h.end AND h.start<n.end
  ), dates AS (
    SELECT label,start AS day FROM evidence
    UNION
    SELECT label,end FROM evidence
  ), bounds AS (
    SELECT label,day AS start,lead(day) OVER (PARTITION BY label ORDER BY day) AS end FROM dates
  ), qualifying AS (
    SELECT b.label,b.start,b.end,min(e.code) AS code
    FROM bounds b JOIN evidence e ON e.label=b.label AND e.start<=b.start AND b.start<e.end
    WHERE b.end IS NOT NULL
    GROUP BY b.label,b.start,b.end HAVING count(DISTINCT e.code)=1
  ), gaps AS (
    SELECT *,lag(end) OVER (PARTITION BY code,label ORDER BY start) IS NOT start AS begins
    FROM qualifying
  ), runs AS (
    SELECT *,sum(begins) OVER (PARTITION BY code,label ORDER BY start) AS run FROM gaps
  ), accepted AS MATERIALIZED (
    SELECT code,label,min(start) AS start,max(end) AS end FROM runs GROUP BY code,label,run
  ), seeded AS (
    SELECT json_extract(p.value,'$[0]') AS code,json_extract(p.value,'$[1]') AS alias,
      coalesce(json_extract(p.value,'$[2]'),'0001-01-01') AS start,
      coalesce(json_extract(p.value,'$[3]'),'9999-12-31') AS end
    FROM json_each(?) p
    UNION
    SELECT DISTINCT code,code,'0001-01-01','9999-12-31' FROM accepted
  ), spellings AS (
    SELECT DISTINCT group_code AS alias FROM amendments WHERE group_code IS NOT NULL
  ), known AS (
    SELECT code,alias,start,end FROM seeded
    UNION
    SELECT k.code,o.alias,k.start,k.end FROM seeded k JOIN spellings o ON upper(o.alias)=upper(k.alias)
  )
  SELECT k.alias,a.code,a.label,max(k.start,a.start) AS start,min(k.end,a.end) AS end
  FROM accepted a JOIN known k ON k.code=a.code AND k.start<a.end AND a.start<k.end
  ${
    observed
      ? `UNION
    SELECT o.alias,a.code,a.label,max(o.start,a.start),min(o.end,a.end)
    FROM accepted a JOIN (
      SELECT group_code AS alias,${amendmentGroupLabel('detail')} AS label,
        min(filing_date) AS start,date(max(filing_date),'+1 day') AS end
      FROM amendments INDEXED BY amendments_by_group_label_date
      WHERE chamber='senat' AND group_code IS NOT NULL
      GROUP BY group_code,${amendmentGroupLabel('detail')}
    ) o ON o.label=a.label AND o.start<a.end AND a.start<o.end
    WHERE NOT EXISTS (SELECT 1 FROM seeded k WHERE k.code=a.code AND upper(k.alias)=upper(o.alias))`
      : ''
  }
`;

/** Materialize the filing crosswalk on a private generation, including copied pre-v4 mirrors. */
export function rebuildAmendmentGroupRoutes(db: SqliteHandle): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS amendment_group_routes(
      alias TEXT NOT NULL,code TEXT NOT NULL,label TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,
      PRIMARY KEY(alias,label,start,end,code)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS amendment_group_routes_by_code ON amendment_group_routes(code);
    CREATE INDEX IF NOT EXISTS amendment_group_routes_by_selector ON amendment_group_routes(upper(alias),start,end,code);
    DELETE FROM amendment_group_routes;
  `);
  db.prepare(
    `INSERT INTO amendment_group_routes(alias,code,label,start,end) ${normalizedRoutes(true)}`,
  ).run(JSON.stringify(historicalLabels), JSON.stringify(filingCodePairs));
  db.exec('ANALYZE amendment_group_routes;');
}

/** Use staged routes when available and the same evidence on a pre-v4 read-only mirror. */
export function amendmentGroupRoutes(db: SqliteHandle): { sql: string; args: string[] } {
  if (hasTable(db, 'amendment_group_routes'))
    return { sql: 'SELECT alias,code,label,start,end FROM amendment_group_routes', args: [] };
  return {
    sql: normalizedRoutes(),
    args: [JSON.stringify(historicalLabels), JSON.stringify(filingCodePairs)],
  };
}

/** Share the verified filing identity between filters and facets. */
export function canonicalAmendmentGroup(row: string, routes: string): string {
  return `CASE WHEN ${row}.chamber='senat' AND ${row}.group_code IS NOT NULL THEN coalesce(
    (SELECT min(r.code) FROM ${routes} r
      WHERE r.alias=${row}.group_code AND r.label=${amendmentGroupLabel(`${row}.detail`)}
        AND r.start<=${row}.filing_date AND ${row}.filing_date<r.end
      HAVING count(DISTINCT r.code)=1),
    ${row}.group_code
  ) ELSE ${row}.group_code END`;
}

/** Preserve literal matches and add verified Sénat filings before pagination. */
export function filterAmendmentGroups(
  db: SqliteHandle,
  filters: Filters,
  input: string,
  chamber: Chamber | undefined,
  {
    textId,
    dossierIds,
    fromDate,
    toDate,
  }: {
    textId?: string | undefined;
    dossierIds?: string[] | undefined;
    fromDate?: string | undefined;
    toDate?: string | undefined;
  },
): { sql: string; args: SqlValue[] } | null {
  // The existing binary index can enumerate spellings without reading amendment payloads.
  const codes = db
    .prepare<{ group_code: string }>(
      'SELECT DISTINCT group_code FROM amendments WHERE group_code IS NOT NULL',
    )
    .all()
    .map((row) => row.group_code);
  const key = input.toUpperCase();
  const exact = codes.filter((code) => code.toUpperCase() === key);
  const exactClause = exact.length ? `group_code IN (${whereIn(exact)})` : '0';
  if (
    chamber === 'assemblee' ||
    (textId && !textId.startsWith('senat:')) ||
    !(hasTable(db, 'amendment_group_routes')
      ? db.prepare('SELECT 1 FROM amendment_group_routes WHERE upper(alias)=? LIMIT 1').get(key)
      : filingCodePairs.some(([code, alias]) => code === key || alias.toUpperCase() === key))
  ) {
    filters.add(exact.length ? `a.${exactClause}` : exactClause, ...exact);
    return null;
  }
  const { sql, args } = amendmentGroupRoutes(db);
  const index = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='amendments_by_group_label_date'",
    )
    .get();
  const literal = new Filters();
  literal.add(exactClause, ...exact);
  literal.eq('chamber', chamber);
  literal.eq('public_text_id', textId);
  literal.dates('filing_date', fromDate, toDate);
  if (dossierIds) literal.add(`dossier_id IN (${whereIn(dossierIds)})`, ...dossierIds);
  filters.add('a.rowid IN (SELECT row_id FROM group_matches)');
  return {
    sql: `routes AS MATERIALIZED (${sql}), selector_routes AS MATERIALIZED (
        SELECT DISTINCT code,start,end FROM routes WHERE upper(alias)=?
      ), selector_dates AS (
        SELECT start AS day FROM selector_routes UNION SELECT end FROM selector_routes
      ), selector_bounds AS (
        SELECT day AS start,lead(day) OVER (ORDER BY day) AS end FROM selector_dates
      ), selector AS MATERIALIZED (
        SELECT min(s.code) AS code,b.start,b.end
        FROM selector_bounds b JOIN selector_routes s ON s.start<=b.start AND b.start<s.end
        WHERE b.end IS NOT NULL
        GROUP BY b.start,b.end HAVING count(DISTINCT s.code)=1
      ), group_matches AS MATERIALIZED (
      ${exact.length ? `SELECT rowid AS row_id FROM amendments${literal.sql} UNION ALL` : ''}
      SELECT candidate.rowid AS row_id FROM selector s
      JOIN routes r ON r.code=s.code AND r.start<s.end AND s.start<r.end
      CROSS JOIN amendments candidate ${!textId && !dossierIds && index ? 'INDEXED BY amendments_by_group_label_date' : ''}
      WHERE candidate.chamber='senat' AND candidate.group_code=r.alias
        AND ${amendmentGroupLabel('candidate.detail')}=+r.label
        AND candidate.filing_date>=max(r.start,s.start${fromDate ? ',?' : ''})
        AND candidate.filing_date<min(r.end,s.end${toDate ? ",coalesce(date(?,'+1 day'),r.end)" : ''})
        ${textId ? 'AND candidate.public_text_id=?' : ''}
        ${dossierIds ? `AND candidate.dossier_id IN (${whereIn(dossierIds)})` : ''}
    ),`,
    args: [
      ...args,
      key,
      ...(exact.length ? literal.args : []),
      ...(fromDate ? [fromDate] : []),
      ...(toDate ? [toDate] : []),
      ...(textId ? [textId] : []),
      ...(dossierIds ?? []),
    ],
  };
}
