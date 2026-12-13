/**
 * @fileoverview Stream Assemblée archives into complete, source-stamped batches.
 * @module services/assemblee/read-assemblee
 */
import { zipEntries } from '../parliament/archives.js';
import { assembleeDossiersBySeance } from '../parliament/schema.js';
import {
  batch,
  type SourceBatch,
  type SourceInput,
  type SourceRow,
  type Table,
} from '../parliament/source-contract.js';
import { MAX_ASSEMBLEE_RECORD_BYTES, readSourceText } from '../parliament/source-text.js';
import { type AnObject, list, object, string, uid } from './assemblee-json.js';
import {
  type AssembleeAmendmentLookup,
  normalizeAssembleeAmendment,
} from './normalize-assemblee-amendment.js';
import {
  addReference,
  normalizeAssembleeDocument,
  normalizeAssembleeDossier,
} from './normalize-assemblee-dossier.js';
import {
  normalizeAssembleeMember,
  normalizeAssembleeOrgan,
  organCode,
} from './normalize-assemblee-member.js';
import { type AssembleeVoteLookup, normalizeAssembleeVote } from './normalize-assemblee-vote.js';

const layouts = {
  'an-amo20': /^json\/(acteur|organe)\/([^/]+)\.json$/,
  'an-dossiers': /^json\/(dossierParlementaire|document)\/([^/]+)\.json$/,
  'an-scrutins': /^json\/(VTANR[^/]+)\.json$/,
  'an-amendements': /^json\/(?:DLR5L\d+N\d+|incorrect_data)\/[^/]+\/(AMANR[^/]+)\.json$/,
};

function amendmentLookup(input: SourceInput): AssembleeAmendmentLookup {
  const names = new Map(
    input.db
      .prepare<{ id: string; name: string }>(
        "SELECT id,name FROM members WHERE chamber='assemblee'",
      )
      .all()
      .map((row) => [row.id, row.name]),
  );
  const groups = publishedGroups(input);
  return {
    memberName: (id) => names.get(id) ?? null,
    groupCode: (id) => groups.get(id)?.code ?? null,
  };
}

function publishedGroups(input: SourceInput) {
  const organs = input.db
    .prepare<{ id: string; label: string | null; detail: string }>(
      "SELECT id,label,detail FROM organs WHERE chamber='assemblee' AND kind='GP'",
    )
    .all();
  return new Map(
    organs.map(({ id, label, detail }) => [
      id,
      { code: organCode(object(JSON.parse(detail))) ?? id, label },
    ]),
  );
}

function voteLookup(input: SourceInput): AssembleeVoteLookup {
  const groups = publishedGroups(input);
  const memberIds = new Set(
    input.db
      .prepare<{ id: string }>("SELECT id FROM members WHERE chamber='assemblee'")
      .all()
      .map(({ id }) => id),
  );
  const dossierIds = new Set(
    input.db
      .prepare<{ id: string }>("SELECT id FROM dossiers WHERE chamber='assemblee'")
      .all()
      .map(({ id }) => id),
  );
  const dossiersByVote = new Map<string, Set<string>>();
  const events = input.db
    .prepare<{ dossier_id: string; detail: string }>(
      `SELECT dossier_id,detail FROM dossier_events WHERE chamber='assemblee' AND json_type(detail,'$.voteRefs')='object'`,
    )
    .all();
  for (const event of events) {
    if (dossierIds.size && !dossierIds.has(event.dossier_id)) continue;
    const refs = list(object(object(JSON.parse(event.detail)).voteRefs).voteRef);
    for (const ref of refs) {
      const voteId = uid(ref);
      if (!voteId) continue;
      const dossiers = dossiersByVote.get(voteId);
      if (dossiers) dossiers.add(event.dossier_id);
      else dossiersByVote.set(voteId, new Set([event.dossier_id]));
    }
  }
  const dossiersBySeance = assembleeDossiersBySeance(input.db, dossierIds);
  type Span = {
    member_id: string;
    organ_id: string;
    start_date: string | null;
    end_date: string | null;
  };
  const groupSpans = Map.groupBy(
    input.db
      .prepare<Span>(
        "SELECT member_id,organ_id,start_date,end_date FROM memberships WHERE chamber='assemblee' AND kind='group'",
      )
      .all()
      .filter((span) => groups.has(span.organ_id)),
    (span) => span.member_id,
  );
  return {
    groups,
    memberIds,
    dossierIds,
    dossiersBySeance,
    dossiersByVote,
    groupAtDate(memberId, voteDate) {
      const ids = new Set(
        groupSpans
          .get(memberId)
          ?.filter(
            (span) =>
              span.start_date &&
              span.start_date <= voteDate &&
              (!span.end_date || span.end_date >= voteDate),
          )
          .map((span) => span.organ_id),
      );
      return ids.size === 1 ? (groups.get([...ids][0] ?? '')?.code ?? null) : null;
    },
  };
}

async function* archiveBatches(input: SourceInput): AsyncGenerator<SourceBatch> {
  const { sourceId } = input;
  if (
    sourceId !== 'an-amo20' &&
    sourceId !== 'an-dossiers' &&
    sourceId !== 'an-scrutins' &&
    sourceId !== 'an-amendements'
  ) {
    throw new Error('The Assemblée archive reader requires a bulk source.');
  }
  const references = new Map<string, SourceRow<'reference_values'>>();
  const organs = new Map<string, AnObject>();
  const actors: AnObject[] = [];
  const votes = sourceId === 'an-scrutins' ? voteLookup(input) : undefined;
  const amendments = sourceId === 'an-amendements' ? amendmentLookup(input) : undefined;
  const kinds = new Set<string>();

  for await (const entry of zipEntries(input.path, input.signal)) {
    const match = layouts[sourceId].exec(entry.name);
    if (!match) throw new Error(`Unexpected entry in ${sourceId} archive.`);
    const kind =
      sourceId === 'an-scrutins'
        ? 'scrutin'
        : sourceId === 'an-amendements'
          ? 'amendement'
          : match[1];
    if (!kind) throw new Error(`Missing record type in ${sourceId} archive.`);
    kinds.add(kind);
    const root = object(
      JSON.parse(await readSourceText(entry.stream, MAX_ASSEMBLEE_RECORD_BYTES, 'Archive record')),
    );
    const record = object(root[kind]);
    const id = uid(record.uid);
    if (!id || id !== (match[2] ?? match[1])?.toUpperCase())
      throw new Error(`Invalid record UID in ${sourceId} archive.`);

    switch (kind) {
      case 'acteur':
        actors.push(record);
        break;
      case 'organe': {
        if (organs.has(id)) throw new Error('Duplicate AMO20 organ UID.');
        organs.set(id, record);
        const rawType = string(record.codeType);
        addReference(references, 'organ_types', rawType, rawType);
        if (rawType === 'GP') {
          const dates = object(record.viMoDe);
          addReference(
            references,
            'groups',
            id,
            string(record.libelle),
            JSON.stringify({
              group_code: organCode(record),
              organ_id: id,
              start_date: dates.dateDebut,
              end_date: dates.dateFin,
            }),
          );
        }
        yield normalizeAssembleeOrgan(record, input);
        break;
      }
      case 'dossierParlementaire':
        yield* normalizeAssembleeDossier(record, input, references);
        break;
      case 'document':
        yield normalizeAssembleeDocument(record, input);
        break;
      case 'scrutin':
        if (votes) yield* normalizeAssembleeVote(record, input, votes, references);
        break;
      case 'amendement':
        if (amendments) {
          if (entry.name.startsWith('json/incorrect_data/'))
            input.skip('an_amendment_incorrect_data');
          const normalized = normalizeAssembleeAmendment(record, input, {
            ...amendments,
            archivePath: entry.name,
          });
          const amendment = normalized[0];
          if (amendment?.table === 'amendments') {
            const fields = amendment.rows[0];
            const rawFate = string(fields?.raw_fate);
            addReference(
              references,
              'amendment_fates',
              rawFate,
              rawFate,
              JSON.stringify({ fate: fields?.fate }),
            );
          }
          yield* normalized;
        }
        break;
    }
  }
  const expected = sourceId === 'an-amo20' || sourceId === 'an-dossiers' ? 2 : 1;
  if (kinds.size !== expected) throw new Error(`Missing record family in ${sourceId} archive.`);
  for (const actor of actors) yield* normalizeAssembleeMember(actor, organs, input);
  if (references.size) yield batch(input, 'reference_values', [...references.values()]);
}

/** Check entry families and coalesce rows across archive records for the staging writer. */
export async function* readAssemblee(input: SourceInput): AsyncGenerator<SourceBatch> {
  const pending = new Map<Table, SourceBatch>();
  let bufferedChars = 0;
  for await (const next of archiveBatches(input)) {
    const previous = pending.get(next.table);
    if (previous) previous.rows.push(...next.rows);
    else pending.set(next.table, next);
    for (const row of next.rows) {
      for (const value of Object.values(row)) {
        if (typeof value === 'string') bufferedChars += value.length;
      }
    }
    if ((previous ?? next).rows.length >= 1000 || bufferedChars >= 4 * 1024 * 1024) {
      yield* pending.values();
      pending.clear();
      bufferedChars = 0;
    }
  }
  yield* pending.values();
}
