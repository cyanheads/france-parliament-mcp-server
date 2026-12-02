/**
 * @fileoverview Assemble parliamentary terms, mandate history, groups, committees and delegations from AMO20.
 * @module services/assemblee/normalize-assemblee-member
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
  chamber,
  date,
  list,
  object,
  requiredUid,
  string,
  uid,
} from './assemblee-json.js';

const committees = new Set([
  'COMPER',
  'COMSENAT',
  'COMSPSENAT',
  'CNPE',
  'CNPS',
  'CMP',
  'COMNL',
  'OFFPAR',
]);
const delegations = new Set(['DELEG', 'DELEGSENAT', 'DELEGBUREAU']);

/** Map published organ types that describe a group, committee or delegation. */
function membershipKind(kind: string | null) {
  if (kind === 'GP' || kind === 'GROUPESENAT') return 'group';
  if (kind && committees.has(kind)) return 'committee';
  if (kind && delegations.has(kind)) return 'delegation';
  return null;
}

/** Interpret the official political organ abbreviation alongside the organ ID. */
export function organCode(organ: AnObject | undefined): string | null {
  return string(organ?.libelleAbrev) ?? string(organ?.libelleAbrege);
}

/** Keep the published organ type and document its applicability span. */
export function normalizeAssembleeOrgan(organ: AnObject, source: SourceInput) {
  const id = requiredUid(organ.uid, /^PO\d+$/, 'organ');
  const dates = object(organ.viMoDe);
  return batch(source, 'organs', [
    {
      id,
      chamber,
      label: string(organ.libelle),
      kind: string(organ.codeType),
      start_date: date(dates.dateDebut),
      end_date: date(dates.dateFin),
      detail: JSON.stringify(organ),
    },
  ]);
}

function senateIdentity(actor: AnObject) {
  for (const address of list(object(actor.adresses).adresse).map(object)) {
    if (string(address.type) !== '23') continue;
    const url = string(address.valElec);
    const match =
      url &&
      /^https?:\/\/(?:www\.)?senat\.fr\/senateur\/[^/?#]*(\d{4}(?:\d[a-z0-9]|[a-z]\d))\.html(?:[?#].*)?$/i.exec(
        url,
      );
    if (url && match?.[1]) return { matricule: match[1].toUpperCase(), url };
  }
  return null;
}

/** Keep parliamentary service history while excluding contact and staff records. */
export function normalizeAssembleeMember(
  actor: AnObject,
  organs: ReadonlyMap<string, AnObject>,
  source: SourceInput,
): SourceBatch[] {
  const id = requiredUid(actor.uid, /^PA\d+$/, 'member');
  const { ident, infoNaissance, dateDeces } = object(actor.etatCivil);
  const { prenom, nom } = object(ident);
  const senate = senateIdentity(actor);
  const mandateRows: SourceRow<'mandates'>[] = [];
  const memberships: SourceRow<'memberships'>[] = [];
  const mandates = list(object(actor.mandats).mandat).map(object);
  const terms = mandates
    .filter((mandate) => mandate.typeOrgane === 'ASSEMBLEE')
    .sort((a, b) => (date(a.dateDebut) ?? '').localeCompare(date(b.dateDebut) ?? ''));
  const currentTerm = terms.findLast((term) => !date(term.dateFin));
  const latestTerm = currentTerm ?? terms.at(-1);
  const earliestTerm = terms[0];
  const termStart = date(latestTerm?.dateDebut);
  const termEnd = date(latestTerm?.dateFin);
  const place = object(object(latestTerm?.election).lieu);
  let latestGroup: { start: string; code: string | null; label: string | null } | undefined;
  for (const mandate of mandates) {
    const mandateId = requiredUid(mandate.uid, /^PM\d+$/, 'mandate');
    const kind = string(mandate.typeOrgane);
    const refs = list(object(mandate.organes).organeRef)
      .map(uid)
      .filter((ref): ref is string => ref !== null);
    const startDate = date(mandate.dateDebut);
    const endDate = date(mandate.dateFin);
    const { collaborateurs: _staff, ...published } = mandate;
    const fields = {
      member_id: id,
      chamber,
      start_date: startDate,
      end_date: endDate,
      detail: JSON.stringify(published),
    };
    mandateRows.push({ ...fields, mandate_id: mandateId, kind, organ_id: refs[0] ?? null });
    const memberKind = membershipKind(kind);
    if (!memberKind) continue;
    for (const organId of refs) {
      const organ = organs.get(organId);
      const label = string(organ?.libelle);
      const role = string(object(mandate.infosQualite).libQualite);
      const membershipId = refs.length > 1 ? `${mandateId}:${organId}` : mandateId;
      memberships.push({
        ...fields,
        membership_id: membershipId,
        kind: memberKind,
        organ_id: organId,
        label,
        role,
      });
      if (
        kind === 'GP' &&
        latestTerm &&
        startDate &&
        (!termStart || !endDate || endDate >= termStart) &&
        (termEnd ? startDate <= termEnd : !endDate) &&
        (!latestGroup || startDate > latestGroup.start)
      ) {
        latestGroup = { start: startDate, code: organCode(organ) ?? organId, label };
      }
    }
  }
  const member = batch(source, 'members', [
    {
      id,
      chamber,
      name: [string(prenom), string(nom)].filter(Boolean).join(' '),
      status: currentTerm ? 'current' : latestTerm ? 'former' : 'non_member',
      group_code: latestGroup?.code ?? null,
      group_name: latestGroup?.label ?? null,
      department: string(place.departement),
      constituency: string(place.numCirco),
      first_date: date(earliestTerm?.dateDebut),
      last_date: termEnd,
      senate_hint: senate?.matricule ?? null,
      official_url: latestTerm ? `${assembly}/dyn/deputes/${id}` : (senate?.url ?? null),
      detail: JSON.stringify({
        etatCivil: { ident, infoNaissance, dateDeces },
        profession: actor.profession,
        uri_hatvp: string(actor.uri_hatvp),
        department_code: string(place.numDepartement),
        senate_url: senate?.url,
      }),
    },
  ]);
  return [
    member,
    ...(mandateRows.length ? [batch(source, 'mandates', mandateRows)] : []),
    ...(memberships.length ? [batch(source, 'memberships', memberships)] : []),
  ];
}
