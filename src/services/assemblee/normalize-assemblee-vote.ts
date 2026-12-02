/**
 * @fileoverview Preserve the public scrutin tally, named positions, group blocks and corrections.
 * @module services/assemblee/normalize-assemblee-vote
 */
import {
  batch,
  type SourceBatch,
  type SourceInput,
  type SourceRow,
} from '../parliament/source-contract.js';
import {
  type AnObject,
  assembly,
  boolean,
  chamber,
  date,
  integer,
  list,
  object,
  requiredUid,
  string,
  uid,
} from './assemblee-json.js';
import { addReference } from './normalize-assemblee-dossier.js';

export interface AssembleeVoteLookup {
  dossierByVote: ReadonlyMap<string, string>;
  groupAtDate(memberId: string, date: string): string | null;
  groups: ReadonlyMap<string, { code: string; label: string | null }>;
  memberIds: ReadonlySet<string>;
}

const voteTypes = new Map([
  ['SPO', 'ordinaire'],
  ['SPS', 'solennel'],
  ['MOC', 'censure'],
]);
const positions = new Map([
  ['pours', 'pour'],
  ['pour', 'pour'],
  ['contres', 'contre'],
  ['contre', 'contre'],
  ['abstentions', 'abstention'],
  ['abstention', 'abstention'],
  ['nonVotants', 'non_votant'],
  ['nonVotant', 'non_votant'],
  ['nonVotantsVolontaires', 'non_votant'],
]);

/** Keep anonymous group counts while resolving only a position's dated group when available. */
export function normalizeAssembleeVote(
  scrutin: AnObject,
  source: SourceInput,
  lookup: AssembleeVoteLookup,
  references: Map<string, SourceRow<'reference_values'>>,
): SourceBatch[] {
  const id = requiredUid(scrutin.uid, /^VTANR5L\d+V\d+$/, 'vote');
  const legislature = string(scrutin.legislature);
  const number = string(scrutin.numero);
  const voteDate = date(scrutin.dateScrutin);
  const type = object(scrutin.typeVote);
  const typeCode = string(type.codeTypeVote);
  const outcome = string(object(scrutin.sort).code)?.toLowerCase();
  const dossierRef = uid(object(object(scrutin.objet).dossierLegislatif).dossierRef);
  const dossierId = dossierRef ?? lookup.dossierByVote.get(id) ?? null;
  const summary = object(scrutin.syntheseVote);
  const tally = object(summary.decompte);
  const { ventilationVotes, miseAuPoint, ...metadata } = scrutin;
  const votes = batch(source, 'votes', [
    {
      id,
      chamber,
      number,
      date: voteDate,
      title: string(scrutin.titre),
      outcome: outcome === 'adopté' ? 'adopted' : outcome === 'rejeté' ? 'rejected' : null,
      vote_type: voteTypes.get(typeCode ?? '') ?? null,
      dossier_id: dossierId,
      vote_link: dossierRef ? 'dossier_ref' : dossierId ? 'acte_vote_ref' : null,
      official_url:
        legislature && number ? `${assembly}/dyn/${legislature}/scrutins/${number}` : null,
      detail: JSON.stringify({
        ...metadata,
        tallies: {
          votants: integer(summary.nombreVotants),
          exprimes: integer(summary.suffragesExprimes),
          majorite_requise: integer(summary.nbrSuffragesRequis),
          pour: integer(tally.pour),
          contre: integer(tally.contre),
          abstentions: integer(tally.abstentions),
          non_votants: integer(tally.nonVotants),
        },
      }),
    },
  ]);
  if (!dossierId) source.skip('an_vote_without_dossier');
  addReference(references, 'vote_codes', typeCode, string(type.libelleTypeVote));
  const voteGroups: SourceRow<'vote_groups'>[] = [];
  const votePositions: SourceRow<'vote_positions'>[] = [];
  const groupContainer = object(object(object(ventilationVotes).organe).groupes);

  for (const [index, item] of list(groupContainer.groupe).entries()) {
    const group = object(item);
    const organId = uid(group.organeRef);
    const knownOrganId = organId && organId !== 'PO0' ? organId : null;
    const groupKey = `${organId ?? 'unresolved'}:${index}`;
    const groupInfo = knownOrganId ? lookup.groups.get(knownOrganId) : undefined;
    const groupCode = groupInfo?.code ?? knownOrganId;
    if (!knownOrganId) source.skip('an_anonymous_vote_group');
    const { vote: rawVote, ...rawGroup } = group;
    const { decompteNominatif, ...groupVote } = object(rawVote);
    const counts = object(groupVote.decompteVoix);
    voteGroups.push({
      vote_id: id,
      group_key: groupKey,
      chamber,
      group_code: groupCode,
      label: groupInfo?.label ?? null,
      majority: positions.get(string(groupVote.positionMajoritaire) ?? '') ?? null,
      provenance: 'published',
      pour: integer(counts.pour),
      contre: integer(counts.contre),
      abstention: integer(counts.abstentions),
      non_votant: integer(counts.nonVotants),
      detail: JSON.stringify({ ...rawGroup, vote: groupVote }),
    });
    for (const [kind, namedList] of Object.entries(object(decompteNominatif))) {
      const position = positions.get(kind);
      for (const named of list(object(namedList).votant)) {
        const voter = object(named);
        const memberId = requiredUid(voter.acteurRef, /^PA\d+$/, 'voter');
        if (lookup.memberIds.size && !lookup.memberIds.has(memberId))
          source.skip('an_orphan_vote_position');
        const cause = string(voter.causePositionVote);
        addReference(references, 'vote_codes', cause, cause);
        votePositions.push({
          vote_id: id,
          member_id: memberId,
          chamber,
          position: position ?? null,
          group_key: knownOrganId ? groupKey : null,
          group_code: groupCode ?? (voteDate ? lookup.groupAtDate(memberId, voteDate) : null),
          delegation: boolean(voter.parDelegation),
          seat: string(voter.numPlace),
          cause,
          detail: JSON.stringify({ ...voter, source_position: kind, source_group_key: groupKey }),
        });
      }
    }
  }
  const corrections: SourceRow<'vote_corrections'>[] = [];
  for (const [kind, containers] of Object.entries(object(miseAuPoint))) {
    for (const container of list(containers).map(object)) {
      const voters = list(container.votant);
      if (voters.length) {
        for (const voter of voters) {
          corrections.push({
            vote_id: id,
            chamber,
            ordinal: corrections.length,
            detail: JSON.stringify({
              ...object(voter),
              source_position: kind,
              position: positions.get(kind) ?? null,
            }),
          });
        }
      } else if (Object.values(container).some((value) => value !== null)) {
        corrections.push({
          vote_id: id,
          chamber,
          ordinal: corrections.length,
          detail: JSON.stringify({ [kind]: container }),
        });
      }
    }
  }
  return [
    votes,
    ...(voteGroups.length ? [batch(source, 'vote_groups', voteGroups)] : []),
    ...(votePositions.length ? [batch(source, 'vote_positions', votePositions)] : []),
    ...(corrections.length ? [batch(source, 'vote_corrections', corrections)] : []),
  ];
}
