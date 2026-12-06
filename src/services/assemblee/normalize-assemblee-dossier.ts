/**
 * @fileoverview Normalize Assemblée dossiers, nested acts and associated documents.
 * @module services/assemblee/normalize-assemblee-dossier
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

const procedures = new Map([
  ['1', 'projet_de_loi'],
  ['2', 'proposition_de_loi'],
  ['3', 'loi_de_finances'],
  ['4', 'loi_de_financement_de_la_securite_sociale'],
  ['5', 'organique'],
  ['6', 'ratification'],
  ['7', 'constitutionnelle'],
  ['8', 'proposition_de_resolution'],
  ['9', 'commission_enquete'],
  ['10', 'mission_information'],
  ['13', 'responsabilite_gouvernementale'],
  ['14', 'responsabilite_presidentielle'],
  ['16', 'petition'],
  ['19', 'rapport_information'],
  ['20', 'allocution'],
  ['21', 'loi_de_finances_rectificative'],
  ['22', 'proposition_de_resolution'],
  ['23', 'proposition_de_loi'],
  ['33', 'approbation_des_comptes'],
]);
const canonicalProcedures = new Set(procedures.values());

/** Check normalized procedure values. Sénat normalization uses a subset of these values. */
export function isCanonicalProcedure(value: string): boolean {
  return canonicalProcedures.has(value);
}

const governmentProcedures = new Set(['1', '3', '4', '6', '21', '33']);
const adoptedCodes = new Set([
  'TSORTF01',
  'TSORTF02',
  'TSORTF03',
  'TSORTF06',
  'TSORTF18',
  'TSORTF19',
]);

const acts = (record: AnObject) => list(object(record.actesLegislatifs).acteLegislatif).map(object);

/** Store global reference labels without overwriting a code reused for different stages. */
export function addReference(
  references: Map<string, SourceRow<'reference_values'>>,
  topic: string,
  code: string | null,
  label: string | null,
  detail?: string,
) {
  if (!code || !label) return;
  const key = `${topic}:${code}`;
  if (!references.has(key))
    references.set(key, { chamber, topic, code, label, detail: detail ?? null });
}

/** Flatten acts in published order and retain parent and document references. */
export function normalizeAssembleeDossier(
  dossier: AnObject,
  source: SourceInput,
  references: Map<string, SourceRow<'reference_values'>>,
): SourceBatch[] {
  const id = requiredUid(dossier.uid, /^DLR5L\d+N\d+$/, 'dossier');
  const legislature = string(dossier.legislature) ?? /^DLR5L(\d+)N/.exec(id)?.[1] ?? null;
  const titles = object(dossier.titreDossier);
  const slug = string(titles.titreChemin);
  const senatePath = string(titles.senatChemin);
  const senateHint =
    senatePath?.match(/(?:^|\/)([a-z\d_-]+)\.html(?:[?#].*)?$/i)?.[1]?.toLowerCase() ?? null;
  const rawProcedure = object(dossier.procedureParlementaire);
  const procedureCode = string(rawProcedure.code);
  const procedure = procedures.get(procedureCode ?? '') ?? null;
  addReference(
    references,
    'procedures',
    procedureCode,
    string(rawProcedure.libelle),
    JSON.stringify({ procedure }),
  );
  const events: SourceRow<'dossier_events'>[] = [];
  const texts: SourceRow<'dossier_event_texts'>[] = [];
  const citations: { promulgation?: AnObject; constitutional_decisions: AnObject[] } = {
    constitutional_decisions: [],
  };
  const finalDecisions = new Set<string>();
  let deposit: AnObject | undefined;
  let lastDate: string | null = null;
  let lastStage: string | null = null;
  let promulgationDate: string | null = null;
  let withdrawn = false;
  let latestDecision: { date: string; rejected: boolean } | undefined;

  function visit(
    act: AnObject,
    parentId: string | null,
    parentCode: string | null,
    stage: string | null,
  ) {
    const eventId = requiredUid(act.uid, /^L\d+-[A-Z0-9-]+$/, 'legislative act');
    const code = string(act.codeActe);
    const labels = object(act.libelleActe);
    const label = string(labels.nomCanonique) ?? string(labels.libelleCourt);
    const actDate = date(act.dateActe);
    const type = string(act['@xsi:type']);
    const { actesLegislatifs: _children, ...detail } = act;
    addReference(
      references,
      'act_codes',
      code,
      string(labels.libelleCourt) ?? label,
      JSON.stringify({
        parent_code: parentCode,
        type,
      }),
    );
    events.push({
      dossier_id: id,
      event_id: eventId,
      chamber,
      parent_id: parentId,
      ordinal: events.length,
      code,
      date: actDate,
      label,
      organ_id: uid(act.organeRef),
      detail: JSON.stringify(detail),
    });
    if (actDate && (!lastDate || actDate >= lastDate)) {
      lastDate = actDate;
      lastStage = stage ?? label;
    }
    if (
      type === 'Promulgation_Type' &&
      actDate &&
      (!promulgationDate || actDate >= promulgationDate)
    ) {
      promulgationDate = actDate;
      citations.promulgation = detail;
    }
    if (type === 'ConclusionEtapeCC_Type') citations.constitutional_decisions.push(detail);
    if (!deposit && type === 'DepotInitiative_Type') deposit = act;
    if (type === 'RetraitInitiative_Type') withdrawn = true;
    // Clear prior rejections in act order when the bill enters a later reading or CMP.
    if (type === 'DepotInitiativeNavette_Type' || type === 'RenvoiCMP_Type')
      latestDecision = undefined;
    const conclusion = string(object(act.statutConclusion).fam_code);
    if (type === 'Decision_Type' && code && conclusion && adoptedCodes.has(conclusion)) {
      if (
        (conclusion === 'TSORTF03' && /2(?:ème|e) assemblée saisie/i.test(stage ?? '')) ||
        (conclusion === 'TSORTF03' && /^(?:AN|SN)(?:[2-9]|NLEC)-DEBATS-DEC$/.test(code)) ||
        conclusion === 'TSORTF19' ||
        /^(?:ANLDEF|ANLUNI)-DEBATS-DEC$/.test(code) ||
        /^CMP-DEBATS-(?:AN|SN)-DEC$/.test(code)
      )
        finalDecisions.add(code);
    }
    if (
      type === 'Decision_Type' &&
      actDate &&
      conclusion &&
      (!latestDecision || actDate >= latestDecision.date)
    ) {
      latestDecision = { date: actDate, rejected: ['TSORTF07', 'TSORTF24'].includes(conclusion) };
    }
    const links = new Map<string, SourceRow<'dossier_event_texts'>>();
    function link(ref: unknown, role: string) {
      const textId = uid(ref);
      if (textId)
        links.set(`${role}:${textId}`, {
          dossier_id: id,
          event_id: eventId,
          chamber,
          text_id: textId,
          role,
        });
    }
    link(act.texteAssocie, 'texte_associe');
    link(act.texteAdopte, 'texte_adopte');
    link(act.texteLoiRef, 'texte_loi');
    for (const item of list(object(act.textesAssocies).texteAssocie)) {
      const linked = object(item);
      link(linked.refTexteAssocie, string(linked.typeTexte) ?? 'texte_associe');
    }
    texts.push(...links.values());
    for (const child of acts(act)) visit(child, eventId, code, stage ?? label);
  }

  for (const act of acts(dossier)) visit(act, null, null, null);
  const initialActCode = string(deposit?.codeActe);
  const initialTextId = uid(deposit?.texteAssocie);
  const origin =
    governmentProcedures.has(procedureCode ?? '') || /^PRJL(?:AN|SN)R/.test(initialTextId ?? '')
      ? 'gouvernement'
      : initialActCode?.startsWith('SN')
        ? 'senat'
        : initialActCode?.startsWith('AN')
          ? 'assemblee'
          : null;
  const cmpBothApproved =
    finalDecisions.has('CMP-DEBATS-AN-DEC') && finalDecisions.has('CMP-DEBATS-SN-DEC');
  const finalApproved =
    cmpBothApproved || [...finalDecisions].some((code) => !code.startsWith('CMP-'));
  const state = promulgationDate
    ? 'promulgated'
    : withdrawn
      ? 'withdrawn'
      : finalApproved
        ? 'adopted'
        : latestDecision?.rejected
          ? 'rejected'
          : deposit && lastDate
            ? 'in_progress'
            : null;
  const { actesLegislatifs: _actes, ...metadata } = dossier;
  const dossierBatch = batch(source, 'dossiers', [
    {
      id,
      chamber,
      title: string(titles.titre),
      slug: slug?.toLowerCase() ?? null,
      legislature,
      senate_hint: senateHint,
      origin,
      procedure,
      state,
      last_date: lastDate,
      last_stage: lastStage,
      promulgation_date: promulgationDate,
      jo_number: string(object(citations.promulgation?.infoJO).numJO),
      official_url: legislature
        ? `${assembly}/dyn/${legislature}/dossiers/${encodeURIComponent(slug ?? id)}`
        : null,
      detail: JSON.stringify({ ...metadata, ...citations }),
    },
  ]);
  return [
    dossierBatch,
    ...(events.length ? [batch(source, 'dossier_events', events)] : []),
    ...(texts.length ? [batch(source, 'dossier_event_texts', texts)] : []),
  ];
}

/** Publish the document independently of a potentially absent parent dossier. */
export function normalizeAssembleeDocument(document: AnObject, source: SourceInput) {
  const id = requiredUid(document.uid, /^[A-Z0-9-]+$/, 'document');
  const chronology = object(object(document.cycleDeVie).chrono);
  const number = string(object(document.notice).numNotice);
  return batch(source, 'texts', [
    {
      id,
      chamber,
      dossier_id: uid(document.dossierRef),
      public_id: id,
      number,
      date:
        date(chronology.dateDepot) ??
        date(chronology.datePublication) ??
        date(chronology.dateCreation),
      title: string(object(document.titres).titrePrincipal),
      official_url: `${assembly}/dyn/opendata/${id}.html`,
      detail: JSON.stringify(document),
    },
  ]);
}
