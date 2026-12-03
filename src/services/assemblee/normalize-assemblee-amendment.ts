/**
 * @fileoverview Normalize the same amendment record from the bulk ZIP, publication feed or detail endpoint.
 * @module services/assemblee/normalize-assemblee-amendment
 */
import { fallenAmendmentLabel } from '../parliament/amendment-fates.js';
import {
  batch,
  type SourceBatch,
  type SourceInput,
  type SourceRow,
} from '../parliament/source-contract.js';
import { plainSearchText } from '../parliament/text.js';
import {
  assembly,
  body,
  chamber,
  date,
  list,
  object,
  requiredUid,
  string,
  uid,
} from './assemblee-json.js';

/** The bulk path supplies the dossier. The publication feed resolves it from its text. */
export interface AssembleeAmendmentLookup {
  archivePath?: string;
  dossierForText?(textId: string): string | null;
  groupCode?(organId: string): string | null;
  memberName?(memberId: string): string | null;
}

const fates = new Map([
  ['adopté', 'adopted'],
  ['rejeté', 'rejected'],
  ['retiré', 'withdrawn'],
  ['non soutenu', 'not_moved'],
  ['irrecevable', 'inadmissible'],
]);
const fallenFateKey = fallenAmendmentLabel.toLowerCase();

function amendmentText(value: unknown): { content: string | null; search: string | null } {
  const published = body(value);
  if (published !== null) return { content: published, search: plainSearchText(published) };
  const structured = object(value);
  if (!Object.keys(structured).length) return { content: null, search: null };
  function* leaves(node: unknown): Generator<string> {
    if (Array.isArray(node)) {
      for (const item of node) yield* leaves(item);
    } else if (typeof node === 'string') {
      yield plainSearchText(node);
    } else {
      for (const [key, field] of Object.entries(object(node))) {
        if (!key.startsWith('@')) yield* leaves(field);
      }
    }
  }
  return { content: JSON.stringify(structured), search: [...leaves(structured)].join(' ') };
}

/** Validate the amendment UID and retain source material alongside its indexed fields. */
export function normalizeAssembleeAmendment(
  value: unknown,
  source: Pick<SourceInput, 'sourceId' | 'revision'>,
  lookup: AssembleeAmendmentLookup,
): SourceBatch[] {
  const root = object(value);
  const amendment = Object.hasOwn(root, 'amendement') ? object(root.amendement) : root;
  const id = requiredUid(amendment.uid, /^AMANR5L\d+[A-Z0-9]+$/, 'amendment');
  const legislature = /^AMANR5L(\d+)PO/.exec(id)?.[1];
  if (!legislature) throw new Error('Missing legislature in Assemblée amendment UID.');
  const identification = object(amendment.identification);
  const prefix = string(identification.prefixeOrganeExamen);
  const lifecycle = object(amendment.cycleDeVie);
  const state = object(lifecycle.etatDesTraitements);
  const fragment = object(amendment.pointeurFragmentTexte);
  const division = object(fragment.division);
  const signataires = object(amendment.signataires);
  const author = object(signataires.auteur);
  const authorId = uid(author.acteurRef);
  const organId = uid(author.groupePolitiqueRef);
  const groupCode = organId ? (lookup.groupCode?.(organId) ?? organId) : null;
  const authorName = authorId ? (lookup.memberName?.(authorId) ?? null) : string(author.typeAuteur);
  const cosigners = list(object(signataires.cosignataires).acteurRef);
  const corps = object(amendment.corps);
  const contenu = object(corps.contenuAuteur);
  const { dispositif: nestedDispositif, exposeSommaire: nestedExpose, ...otherContent } = contenu;
  const { dispositif: directDispositif, exposeSommaire: directExpose, ...otherBody } = corps;
  const dispositif = amendmentText(
    nestedDispositif ??
      directDispositif ??
      contenu.dispositifAmdtCreditPLF ??
      contenu.dispositifAmdtCreditPLFR,
  );
  const expose = amendmentText(nestedExpose ?? directExpose);
  const cartouche = string(corps.cartoucheInformatif);
  const treatment = string(object(state.sousEtat).libelle);
  const mainTreatment = object(state.etat);
  const treatmentCode = string(mainTreatment.code);
  const rawFate = string(lifecycle.sort) ?? treatment ?? string(mainTreatment.libelle);
  const fateKey = rawFate?.toLowerCase() ?? '';
  // Preserve withdrawal and inadmissibility when treatment data conflicts with Tombé.
  const fate =
    fates.get(fateKey) ??
    (treatmentCode === 'RT'
      ? 'withdrawn'
      : treatmentCode?.startsWith('IR') || /\birrecevable\b/iu.test(cartouche ?? '')
        ? 'inadmissible'
        : fateKey === fallenFateKey
          ? 'fell'
          : null);
  const [, archiveDossier, archiveText] = lookup.archivePath?.split('/') ?? [];
  const textId = uid(amendment.texteLegislatifRef) ?? archiveText?.toUpperCase() ?? null;
  const dossierId = archiveDossier
    ? /^DLR5L\d+N\d+$/i.test(archiveDossier)
      ? archiveDossier.toUpperCase()
      : null
    : textId
      ? (lookup.dossierForText?.(textId) ?? null)
      : null;
  const officialUrl = `${assembly}/dyn/${legislature}/amendements/${id}`;
  const article =
    string(division.articleDesignation) ??
    string(division.titre) ??
    string(division.articleDesignationCourte);
  const result: SourceBatch[] = [
    batch(source, 'amendments', [
      {
        id,
        chamber,
        number: string(identification.numeroLong),
        text_id: textId,
        public_text_id: textId,
        dossier_id: dossierId,
        article,
        author_id: authorId,
        author: authorName ?? string(signataires.libelle),
        cosigner_count: cosigners.length,
        group_code: groupCode,
        filing_date: date(lifecycle.dateDepot),
        stage: prefix === 'AN' ? 'séance' : prefix ? 'commission' : null,
        fate,
        raw_fate: rawFate,
        official_url: officialUrl,
        dispositif: dispositif.content,
        expose: expose.content,
        search_text: [cartouche, body(contenu.avantAppel)]
          .filter((part): part is string => part != null)
          .map(plainSearchText)
          .concat(dispositif.search ?? '', expose.search ?? '')
          .join('\n'),
        detail: JSON.stringify({
          ...amendment,
          corps: Object.keys(corps).length
            ? {
                ...otherBody,
                contenuAuteur: {
                  ...otherContent,
                  dispositif: typeof nestedDispositif === 'object' ? nestedDispositif : undefined,
                  exposeSommaire: typeof nestedExpose === 'object' ? nestedExpose : undefined,
                },
                dispositif: typeof directDispositif === 'object' ? directDispositif : undefined,
                exposeSommaire: typeof directExpose === 'object' ? directExpose : undefined,
              }
            : amendment.corps,
          pdf_url: `${officialUrl}.pdf`,
        }),
      },
    ]),
  ];
  const signers: SourceRow<'amendment_signers'>[] = [];
  if (authorId || author.typeAuteur) {
    signers.push({
      amendment_id: id,
      chamber,
      ordinal: 0,
      member_id: authorId,
      name: authorName,
      role: string(author.typeAuteur),
      group_code: groupCode,
    });
  }
  for (const [index, cosigner] of cosigners.entries()) {
    const memberId = uid(cosigner);
    if (!memberId) continue;
    signers.push({
      amendment_id: id,
      chamber,
      ordinal: index + 1,
      member_id: memberId,
      name: lookup.memberName?.(memberId) ?? null,
      role: 'cosigner',
    });
  }
  if (signers.length) result.push(batch(source, 'amendment_signers', signers));
  const relations: SourceRow<'amendment_relations'>[] = [];
  for (const [kind, relatedId] of [
    ['parent', uid(amendment.amendementParentRef)],
    ['discussion_commune', string(object(amendment.discussionCommune).idDiscussion)],
    ['discussion_identique', string(object(amendment.discussionIdentique).idDiscussion)],
  ] as const) {
    if (relatedId) relations.push({ amendment_id: id, chamber, kind, related_id: relatedId });
  }
  if (relations.length) result.push(batch(source, 'amendment_relations', relations));
  return result;
}
