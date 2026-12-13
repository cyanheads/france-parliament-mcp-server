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
  dossierIds: ReadonlySet<string>;
  dossiersBySeance: ReadonlyMap<string, ReadonlySet<string>>;
  dossiersByVote: ReadonlyMap<string, ReadonlySet<string>>;
  groupAtDate(memberId: string, date: string): string | null;
  groups: ReadonlyMap<string, { code: string; label: string | null }>;
  memberIds: ReadonlySet<string>;
}

/** Published Assemblée causePositionVote labels not carried inline on scrutin rows. */
export const assembleeVoteCauseLabels: ReadonlyMap<string, string> = new Map([
  ['PAN', 'Président de l’Assemblée nationale'],
  ['MG', 'Membre du gouvernement'],
  ['PSE', 'Président de séance'],
]);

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
  const voteType = voteTypes.get(typeCode ?? '') ?? null;
  const outcome = string(object(scrutin.sort).code)?.toLowerCase();
  const dossierRef = uid(object(object(scrutin.objet).dossierLegislatif).dossierRef);
  const validDossierRef =
    dossierRef && (lookup.dossierIds.size === 0 || lookup.dossierIds.has(dossierRef))
      ? dossierRef
      : null;
  if (dossierRef && !validDossierRef) source.skip('an_orphan_vote_dossier_ref');
  const dossierLinks = new Map<string, string>();
  for (const linkedId of lookup.dossiersByVote.get(id) ?? []) {
    dossierLinks.set(linkedId, 'acte_vote_ref');
  }
  if (validDossierRef) dossierLinks.set(validDossierRef, 'dossier_ref');
  if (dossierLinks.size === 0 && !dossierRef && voteType === 'ordinaire') {
    const seanceRef = uid(scrutin.seanceRef);
    const sittingDossiers = seanceRef ? lookup.dossiersBySeance.get(seanceRef) : undefined;
    if (sittingDossiers?.size === 1) {
      const [inferred] = sittingDossiers;
      if (inferred) dossierLinks.set(inferred, 'seance_ref');
    }
  }
  const sortedLinks = [...dossierLinks.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const singleLink = sortedLinks.length === 1 ? sortedLinks[0] : undefined;
  const dossierId = singleLink ? singleLink[0] : null;
  const voteLink = singleLink
    ? singleLink[1]
    : sortedLinks.length > 1
      ? validDossierRef
        ? 'dossier_ref'
        : 'acte_vote_ref'
      : null;
  const voteDossiers: SourceRow<'vote_dossiers'>[] = sortedLinks.map(([linkedId, link]) => ({
    vote_id: id,
    chamber,
    dossier_id: linkedId,
    vote_link: link,
  }));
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
      vote_type: voteType,
      dossier_id: dossierId,
      vote_link: voteLink,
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
  if (sortedLinks.length === 0) source.skip('an_vote_without_dossier');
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
        addReference(
          references,
          'vote_codes',
          cause,
          cause ? (assembleeVoteCauseLabels.get(cause) ?? cause) : null,
        );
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
  const pushCorrection = (detail: AnObject) => {
    corrections.push({
      vote_id: id,
      chamber,
      ordinal: corrections.length,
      detail: JSON.stringify(detail),
    });
  };
  const pushVoterCorrections = (
    voters: unknown[],
    sourcePosition: string,
    position: string | null,
  ) => {
    for (const voter of voters) {
      pushCorrection({
        ...object(voter),
        source_position: sourcePosition,
        position,
      });
    }
  };
  for (const [kind, containers] of Object.entries(object(miseAuPoint))) {
    for (const container of list(containers).map(object)) {
      if (kind === 'dysfonctionnement') {
        const unexpected: AnObject = {};
        for (const [subKind, subValue] of Object.entries(container)) {
          const position = positions.get(subKind);
          if (position) {
            for (const entry of list(subValue)) {
              const subContainer = object(entry);
              const voters = list(subContainer.votant);
              if (voters.length) {
                pushVoterCorrections(voters, `${kind}.${subKind}`, position);
              } else if (
                typeof entry !== 'object' ||
                Object.values(subContainer).some((value) => value !== null)
              ) {
                unexpected[subKind] = subValue;
              }
            }
          } else if (
            subValue != null &&
            (typeof subValue !== 'object' ||
              Array.isArray(subValue) ||
              Object.keys(object(subValue)).length > 0)
          ) {
            unexpected[subKind] = subValue;
          }
        }
        if (Object.keys(unexpected).length) pushCorrection({ [kind]: unexpected });
        continue;
      }
      const voters = list(container.votant);
      if (voters.length) {
        pushVoterCorrections(voters, kind, positions.get(kind) ?? null);
      } else if (Object.values(container).some((value) => value !== null)) {
        pushCorrection({ [kind]: container });
      }
    }
  }
  return [
    votes,
    ...(voteDossiers.length ? [batch(source, 'vote_dossiers', voteDossiers)] : []),
    ...(voteGroups.length ? [batch(source, 'vote_groups', voteGroups)] : []),
    ...(votePositions.length ? [batch(source, 'vote_positions', votePositions)] : []),
    ...(corrections.length ? [batch(source, 'vote_corrections', corrections)] : []),
  ];
}
