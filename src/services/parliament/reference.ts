/**
 * @fileoverview Enumerate published vocabularies, source revisions, and measured mirror coverage.
 * @module services/parliament/reference
 */
import type { SqliteHandle } from '@cyanheads/mcp-ts-core/mirror';
import { z } from 'zod';
import { organCode } from '../assemblee/normalize-assemblee-member.js';
import { assembleeVoteCauseLabels } from '../assemblee/normalize-assemblee-vote.js';
import { readSourceStatus, type SourceStatus, withSnapshot } from '../mirror/catalog.js';
import { publicationBase, sources } from '../mirror/source-files.js';
import { recoverFallenFate } from './amendment-fates.js';
import { dossierActivity, dossierCoverage } from './dossier-activity.js';
import { identifierGuide, invalid } from './identifiers.js';
import { type Coverage, type Data, record, records } from './queries.js';

const codeTopics = [
  'groups',
  'procedures',
  'act_codes',
  'vote_codes',
  'organ_types',
  'amendment_fates',
] as const;
const codeTopicSet = new Set<string>(codeTopics);
const codeTopicsList = codeTopics.join(', ');

export const topics = ['identifiers', 'coverage', 'data_status', ...codeTopics] as const;
const baseline: Data[] = [
  {
    chamber: 'assemblee',
    family: 'members, dossiers, votes, amendments',
    scope:
      '17th legislature, including earlier mandates and carried-over dossiers. Recorded votes begin October 2024.',
  },
  { chamber: 'senat', family: 'members', scope: 'Senators since 1958.' },
  {
    chamber: 'senat',
    family: 'dossiers',
    scope: 'Since October 1977, with some earlier adopted texts since October 1958.',
  },
  { chamber: 'senat', family: 'votes', scope: 'Nominal roll calls since October 2006.' },
  {
    chamber: 'senat',
    family: 'amendments',
    scope:
      'Séance since October 2001. Commission coverage is published as starting October 2010; consult the observed filing dates.',
  },
];
const counts = z.record(z.string(), z.number());
type Topic = (typeof topics)[number];
function attribute(rows: SourceStatus[]) {
  return rows
    .filter((s) => s.revision !== null)
    .map((s) => ({
      producer: s.producer,
      dataset_url: s.dataset_url,
      last_updated: s.last_modified ?? s.published_at,
    }));
}

function configuredSources(status: SourceStatus[]) {
  const configured = [
    ...Object.entries(sources).map(([id, s]) => ({
      source_id: id,
      url: s.url,
      dataset_url: s.dataset,
      producer: s.producer,
    })),
    {
      source_id: 'an-publication',
      url: publicationBase,
      dataset_url: publicationBase,
      producer: 'Assemblée nationale',
    },
  ];
  return configured.map((s) => {
    const current = status.find((row) => row.source_id === s.source_id);
    return current
      ? {
          ...s,
          ...current,
          skipped: counts.parse(JSON.parse(current.skipped)),
          rows: counts.parse(JSON.parse(current.rows)),
        }
      : { ...s, revision: null, last_success: null };
  });
}

function snapshotItems(
  db: SqliteHandle,
  topic: Exclude<Topic, 'identifiers' | 'data_status' | 'coverage'>,
) {
  if (topic === 'groups') {
    const assemblee = db
      .prepare<{ id: string; label: string | null; detail: string | null }>(
        `SELECT id,label,detail FROM organs WHERE chamber='assemblee' AND kind='GP'
         AND (start_date IS NULL OR start_date<=date('now'))
         AND (end_date IS NULL OR end_date>=date('now')) ORDER BY id`,
      )
      .all()
      .map((row) => ({
        chamber: 'assemblee',
        code: organCode(record(row)) ?? row.id,
        organ_id: row.id,
        label: row.label,
      }))
      .sort((a, b) => a.code.localeCompare(b.code));
    return [
      ...assemblee,
      ...records(
        db,
        `SELECT DISTINCT chamber,group_code code,group_name label
         FROM members WHERE chamber='senat' AND status='current' AND group_code IS NOT NULL
         ORDER BY code,label`,
      ),
    ];
  }
  const items = records(
    db,
    'SELECT DISTINCT chamber,code,label,detail FROM reference_values WHERE topic=? ORDER BY chamber,code,label',
    topic,
  );
  if (topic === 'amendment_fates') {
    return items.map((item) =>
      item.chamber === 'assemblee' ? recoverFallenFate(item, item.code) : item,
    );
  }
  if (topic === 'vote_codes') {
    return items.map((item) => {
      if (
        item.chamber === 'assemblee' &&
        typeof item.code === 'string' &&
        (item.label === item.code || item.label === null)
      ) {
        const label = assembleeVoteCauseLabels.get(item.code);
        if (label) return { ...item, label };
      }
      return item;
    });
  }
  return items;
}

/**
 * The rows the first import publishes for these codes, so a lookup resolves the same before and
 * after it. Sénat status codes (`stavot:*`) stay unavailable until the import.
 */
const baselineVoteCodes = [
  ...Object.entries({ '1': 'pour', '2': 'contre', '3': 'abstention', '4': 'non-votant' }).map(
    ([source_code, label]) => ({
      chamber: 'senat',
      code: `posvot:${source_code}`,
      label,
      source_code,
      source_table: 'posvot',
    }),
  ),
  ...[
    ...Object.entries({
      SPO: 'scrutin public ordinaire',
      SPS: 'scrutin public solennel',
      MOC: 'motion de censure',
    }),
    ...assembleeVoteCauseLabels.entries(),
  ].map(([code, label]) => ({ chamber: 'assemblee', code, label })),
];

function normalizeCodes(codes: readonly string[] | undefined): Set<string> | undefined {
  if (!codes) return undefined;
  const normalized = new Set<string>();
  for (const raw of codes) {
    const trimmed = raw.trim();
    if (trimmed) normalized.add(trimmed);
  }
  return normalized.size ? normalized : undefined;
}

export async function listReference(topic: Topic, codes?: readonly string[]) {
  const requestedCodes = normalizeCodes(codes);
  if (requestedCodes && !codeTopicSet.has(topic)) {
    invalid(
      'codes',
      `codes lookup is only supported for ${codeTopicsList}.`,
      `Use codes with ${codeTopicsList}, or omit codes to inspect ${topic}.`,
    );
  }
  const cold =
    'Mirror has not completed its first import. Run npx -y @cyanheads/france-parliament-mcp-server mirror:init.';
  if (topic === 'identifiers' || topic === 'data_status') {
    const state = await readSourceStatus();
    const items =
      topic === 'identifiers'
        ? Object.entries(identifierGuide).map(([entity, accepted]) => ({ entity, accepted }))
        : configuredSources(state.sources);
    return {
      topic,
      items,
      sources: attribute(state.sources),
      notice: state.generation ? null : cold,
    };
  }

  const result = await withSnapshot((db, _generation, sourceStatus, publishedAt) => ({
    items:
      topic === 'coverage'
        ? dossierCoverage(
            db,
            dossierActivity(db, publishedAt()),
            db.prepare<Coverage>('SELECT * FROM coverage ORDER BY chamber,family,stage').all(),
          ).map((row) => ({ ...row }))
        : snapshotItems(db, topic),
    sources: attribute(sourceStatus()),
  }));
  const observed = result?.items ?? [];
  const items =
    topic === 'coverage'
      ? [...baseline, ...observed]
      : topic === 'vote_codes' && !result
        ? baselineVoteCodes
        : observed;
  if (!requestedCodes) {
    return { topic, items, sources: result?.sources ?? [], notice: result ? null : cold };
  }
  const matchedCodes = new Set<string>();
  const filtered = items.filter((item) => {
    if (!('code' in item) || typeof item.code !== 'string' || !requestedCodes.has(item.code))
      return false;
    matchedCodes.add(item.code);
    return true;
  });
  const unknown_codes = [...requestedCodes.difference(matchedCodes)];
  const notice = !result
    ? cold
    : unknown_codes.length
      ? 'Some requested codes were not found in this table. Call frparl_list_reference without codes to inspect all available codes.'
      : null;
  return {
    topic,
    items: filtered,
    unknown_codes,
    sources: result?.sources ?? [],
    notice,
  };
}
