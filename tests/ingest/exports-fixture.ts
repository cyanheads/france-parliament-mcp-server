/** @fileoverview Synthetic official archive and roster exports with explicit cross-chamber keys. */
import type { ArchiveSource } from '../../src/services/mirror/source-files.js';
import { jsonArchive } from './archive-fixture.js';
import { ameliArchive, doslegArchive } from './senat-fixture.js';

export const assemblyAmendmentId = 'AMANR5L17PO1B17P0D1N7';
export const secondAmendmentId = 'AMANR5L17PO1B17P0D1N8';
const documentId = 'PRJLANR5L17B0017';
const dossierId = 'DLR5L17N17';

export function amendment(id: string, text: string, cosigner?: string) {
  return {
    amendement: {
      uid: { '#text': id },
      identification: {
        numeroLong: id === assemblyAmendmentId ? '7' : '8',
        prefixeOrganeExamen: 'CL',
      },
      texteLegislatifRef: documentId,
      cycleDeVie: { dateDepot: '2026-10-02T09:00:00', sort: 'Adopté' },
      pointeurFragmentTexte: { division: { articleDesignation: 'Article 1' } },
      signataires: {
        auteur: { acteurRef: 'PA1', groupePolitiqueRef: 'PO1' },
        cosignataires: { acteurRef: cosigner },
      },
      corps: { contenuAuteur: { dispositif: { '#text': text }, exposeSommaire: '<p>Motif</p>' } },
    },
  };
}

export function amendmentArchive(includeSecond: boolean) {
  return jsonArchive({
    [`json/${dossierId}/${documentId}/${assemblyAmendmentId}.json`]: amendment(
      assemblyAmendmentId,
      '<p>Texte initial</p>',
      'PA2',
    ),
    ...(includeSecond
      ? {
          [`json/incorrect_data/${documentId}/${secondAmendmentId}.json`]: amendment(
            secondAmendmentId,
            '<p>Ancienne proposition</p>',
          ),
        }
      : {}),
  });
}

export function sourceExports(): Record<ArchiveSource, Buffer> {
  const senateMember = '01001A';
  const roster = (results: Record<string, string | null>[]) =>
    Buffer.from(JSON.stringify({ results }));
  return {
    'an-amo20': jsonArchive({
      'json/acteur/PA1.json': {
        acteur: {
          uid: { '#text': 'PA1' },
          etatCivil: { ident: { prenom: { '#text': 'André' }, nom: 'Fictif' } },
          adresses: {
            adresse: { type: '23', valElec: 'https://www.senat.fr/senateur/fictif01001a.html' },
          },
          mandats: {
            mandat: [
              {
                uid: 'PM1',
                typeOrgane: 'ASSEMBLEE',
                dateDebut: '2024-07-01',
                dateFin: { '@xsi:nil': 'true' },
              },
              {
                uid: 'PM2',
                typeOrgane: 'GP',
                dateDebut: '2024-07-01',
                organes: { organeRef: 'PO1' },
              },
            ],
          },
        },
      },
      'json/acteur/PA2.json': {
        acteur: { uid: 'PA2', etatCivil: { ident: { prenom: 'Zoé', nom: 'Exemple' } } },
      },
      'json/organe/PO1.json': {
        organe: { uid: 'PO1', codeType: 'GP', libelle: 'Groupe exemple', libelleAbrev: 'GEX' },
      },
    }),
    'an-dossiers': jsonArchive({
      [`json/dossierParlementaire/${dossierId}.json`]: {
        dossierParlementaire: {
          uid: dossierId,
          titreDossier: {
            titre: 'Projet de démonstration',
            titreChemin: 'projet-demonstration',
            senatChemin: 'https://www.senat.fr/dossier-legislatif/pjl26-017.html',
          },
          actesLegislatifs: {
            acteLegislatif: {
              uid: 'L17-LECTURE',
              codeActe: 'AN1',
              actesLegislatifs: {
                acteLegislatif: [
                  {
                    uid: 'L17-DEPOT',
                    codeActe: 'AN1-DEPOT',
                    texteAssocie: documentId,
                    dateActe: '2026-10-02',
                  },
                  {
                    uid: 'L17-VOTE',
                    codeActe: 'AN1-VOTE',
                    voteRefs: { voteRef: 'VTANR5L17V1' },
                    dateActe: '2026-10-03',
                  },
                  {
                    uid: 'L17-SEANCE',
                    codeActe: 'AN1-DEBATS-SEANCE',
                    '@xsi:type': 'DiscussionSeancePublique_Type',
                    reunionRef: 'RUANR5L17S2026IDS17',
                    dateActe: '2026-10-03',
                  },
                ],
              },
            },
          },
        },
      },
      [`json/document/${documentId}.json`]: {
        document: {
          uid: documentId,
          dossierRef: dossierId,
          titres: { titrePrincipal: 'Document de démonstration' },
          notice: { numNotice: '17' },
        },
      },
    }),
    'an-scrutins': jsonArchive({
      'json/VTANR5L17V1.json': {
        scrutin: {
          uid: 'VTANR5L17V1',
          legislature: '17',
          numero: '1',
          dateScrutin: '2026-10-03T15:00:00',
          titre: 'Vote de démonstration',
          sort: { code: 'adopté' },
          syntheseVote: { nombreVotants: '2', decompte: { pour: { '#text': '1' } } },
          ventilationVotes: {
            organe: {
              groupes: {
                groupe: [
                  {
                    organeRef: 'PO0',
                    vote: {
                      decompteVoix: { pour: '1' },
                      decompteNominatif: {
                        pours: { votant: { acteurRef: 'PA1', parDelegation: 'true' } },
                      },
                    },
                  },
                  {
                    organeRef: 'PO0',
                    vote: {
                      decompteVoix: { contre: '1' },
                      decompteNominatif: { contres: { votant: [{ acteurRef: 'PA404' }] } },
                    },
                  },
                ],
              },
            },
          },
          miseAuPoint: { contres: { votant: { acteurRef: 'PA1' } } },
        },
      },
      'json/VTANR5L17V2.json': {
        scrutin: {
          uid: 'VTANR5L17V2',
          legislature: '17',
          numero: '2',
          dateScrutin: '2026-10-03T16:00:00',
          seanceRef: 'RUANR5L17S2026IDS17',
          typeVote: { codeTypeVote: 'SPO', libelleTypeVote: 'scrutin public ordinaire' },
          titre: 'Amendement sans dossierRef',
          objet: { dossierLegislatif: null },
          sort: { code: 'adopté' },
          syntheseVote: { nombreVotants: '1', decompte: { pour: '1' } },
        },
      },
    }),
    'an-amendements': amendmentArchive(true),
    'sn-general': roster([
      {
        Matricule: '01001a ',
        Prenom_usuel: 'André',
        Nom_usuel: 'Fictif',
        Etat: 'ACTIF',
        Date_naissance: '1971/10/01',
      },
      { Matricule: '01002B', Prenom_usuel: 'Zoé', Nom_usuel: 'Exemple', Etat: 'ANCIEN' },
    ]),
    'sn-histogroupes': roster([
      {
        Matricule: senateMember,
        Code_du_groupe_politique: 'GEX',
        Nom_court_du_groupe_politique: 'Groupe exemple',
        Id_appartenance: '8',
        Date_de_debut_d_appartenance: '2023/10/01',
        Id_fonction_occupee: '4',
        Nom_court_fonction: 'Membre',
      },
    ]),
    'sn-elusen': roster([
      { Matricule: senateMember, Identifiant_mandat: '6', Date_de_debut_de_mandat: '2023/09/30' },
    ]),
    'sn-coms': roster([
      {
        Matricule: senateMember,
        Type_commission: 'Délégation',
        Nom_commission: 'Délégation exemple',
        Id_d_appartenance: '9',
        Id_de_fonction: '5',
        Fonction: 'Président',
      },
    ]),
    'sn-dosleg': doslegArchive(),
    'sn-ameli': ameliArchive(),
  };
}
