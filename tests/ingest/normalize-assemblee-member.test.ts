/** @fileoverview Normalize Assemblée AMO20 member terms, effective dates, and latest-term fields. */
import { describe, expect, it } from 'vitest';
import type { AnObject } from '../../src/services/assemblee/assemblee-json.js';
import { normalizeAssembleeMember } from '../../src/services/assemblee/normalize-assemblee-member.js';

const source = { sourceId: 'an-amo20' as const, revision: 'fixture' };

const organs = new Map<string, AnObject>([
  ['PO840056', { uid: 'PO840056', codeType: 'GP', libelle: 'Non inscrit', libelleAbrev: 'NI' }],
  ['PO845454', { uid: 'PO845454', codeType: 'GP', libelle: 'Les Démocrates', libelleAbrev: 'DEM' }],
  [
    'PO845470',
    { uid: 'PO845470', codeType: 'GP', libelle: 'Horizons & Indépendants', libelleAbrev: 'HOR' },
  ],
  [
    'PO845407',
    {
      uid: 'PO845407',
      codeType: 'GP',
      libelle: 'Ensemble pour la République',
      libelleAbrev: 'EPR',
    },
  ],
]);

function parseDetail(detail: unknown): Record<string, unknown> {
  return typeof detail === 'string' ? (JSON.parse(detail) as Record<string, unknown>) : {};
}

function normalize(actor: AnObject) {
  const batches = normalizeAssembleeMember(actor, organs, source);
  const member = batches.find((b) => b.table === 'members')?.rows[0];
  const mandates = batches.find((b) => b.table === 'mandates')?.rows ?? [];
  const memberships = batches.find((b) => b.table === 'memberships')?.rows ?? [];
  if (!member) throw new Error('Expected a normalized member row.');
  return {
    member,
    detail: parseDetail(member.detail),
    mandates,
    memberships,
  };
}

function makeActor(id: string, prenom: string, nom: string, mandats: AnObject[]): AnObject {
  return {
    uid: id,
    etatCivil: { ident: { prenom, nom } },
    mandats: { mandat: mandats },
  };
}

describe('normalizeAssembleeMember', () => {
  it('characterizes single-term fallback to dateDebut, non-member actors, and staff stripping', () => {
    const simple = normalize(
      makeActor('PA100', 'Claire', 'Exemple', [
        {
          uid: 'PM100',
          typeOrgane: 'ASSEMBLEE',
          dateDebut: '2024-07-07',
          dateFin: { '@xsi:nil': 'true' },
          election: { lieu: { departement: 'Rhône', numDepartement: '69', numCirco: '2' } },
          collaborateurs: { collaborateur: [{ nom: 'Privé' }] },
        },
        {
          uid: 'PM101',
          typeOrgane: 'GP',
          dateDebut: '2024-07-18',
          organes: { organeRef: 'PO845454' },
          infosQualite: { libQualite: 'Membre du' },
        },
      ]),
    );
    expect(simple.member).toMatchObject({
      id: 'PA100',
      name: 'Claire Exemple',
      status: 'current',
      first_date: '2024-07-07',
      last_date: null,
      department: 'Rhône',
      constituency: '2',
      group_code: 'DEM',
      group_name: 'Les Démocrates',
      official_url: 'https://www.assemblee-nationale.fr/dyn/deputes/PA100',
    });
    expect(simple.detail.department_code).toBe('69');
    expect(simple.mandates[0]?.start_date).toBe('2024-07-07');
    expect(parseDetail(simple.mandates[0]?.detail)).not.toHaveProperty('collaborateurs');

    const nonMember = normalize({
      uid: 'PA101',
      etatCivil: { ident: { prenom: 'Louis', nom: 'Ministre' } },
      adresses: {
        adresse: {
          type: '23',
          valElec: 'https://www.senat.fr/senateur/ministre_louis12345a.html',
        },
      },
      mandats: {
        mandat: [{ uid: 'PM102', typeOrgane: 'GOUVERNEMENT', dateDebut: '2024-09-21' }],
      },
    });
    expect(nonMember.member).toMatchObject({
      id: 'PA101',
      status: 'non_member',
      first_date: null,
      last_date: null,
      group_code: null,
      group_name: null,
      department: null,
      constituency: null,
      senate_hint: '12345A',
      official_url: 'https://www.senat.fr/senateur/ministre_louis12345a.html',
    });
  });

  it('uses mandature.datePriseFonction for replacement deputy first_date while preserving mandates.start_date (PA793556)', () => {
    const { member, detail, mandates } = normalize(
      makeActor('PA793556', 'Sabine', 'Gervais', [
        {
          uid: 'PM881201',
          typeOrgane: 'ASSEMBLEE',
          dateDebut: '2024-07-07',
          dateFin: { '@xsi:nil': 'true' },
          mandature: { datePriseFonction: '2026-04-27' },
          election: {
            lieu: { departement: 'Charente-Maritime', numDepartement: '17', numCirco: '1' },
          },
        },
        {
          uid: 'PM881202',
          typeOrgane: 'GP',
          dateDebut: '2026-04-27',
          dateFin: '2026-04-27',
          organes: { organeRef: 'PO840056' },
          infosQualite: { libQualite: 'Député non-inscrit' },
        },
        {
          uid: 'PM881272',
          typeOrgane: 'GP',
          dateDebut: '2026-04-28',
          dateFin: { '@xsi:nil': 'true' },
          organes: { organeRef: 'PO845454' },
          infosQualite: { libQualite: 'Membre du' },
        },
      ]),
    );

    expect(member).toMatchObject({
      id: 'PA793556',
      status: 'current',
      first_date: '2026-04-27',
      last_date: null,
      department: 'Charente-Maritime',
      constituency: '1',
      group_code: 'DEM',
      group_name: 'Les Démocrates',
    });
    expect(detail.department_code).toBe('17');
    expect(mandates.find((m) => m.mandate_id === 'PM881201')?.start_date).toBe('2024-07-07');
  });

  it('orders multi-mandate returning deputies deterministically regardless of upstream array order (PA642868)', () => {
    const term1: AnObject = {
      uid: 'PM843122',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2024-10-21',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Nord', numDepartement: '59', numCirco: '14' } },
    };
    const term2: AnObject = {
      uid: 'PM858305',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2026-04-06',
      mandature: { datePriseFonction: '2025-01-24' },
      election: { lieu: { departement: 'Nord', numDepartement: '59', numCirco: '14' } },
    };
    const gps: AnObject[] = [
      {
        uid: 'PM845846',
        typeOrgane: 'GP',
        dateDebut: '2024-07-19',
        dateFin: '2024-10-21',
        organes: { organeRef: 'PO845407' },
      },
      {
        uid: 'PM858590',
        typeOrgane: 'GP',
        dateDebut: '2025-01-24',
        dateFin: '2025-01-24',
        organes: { organeRef: 'PO840056' },
      },
      {
        uid: 'PM859174',
        typeOrgane: 'GP',
        dateDebut: '2025-01-25',
        dateFin: '2026-04-06',
        organes: { organeRef: 'PO845470' },
      },
    ];

    for (const ordered of [
      [term1, term2, ...gps],
      [term2, term1, ...gps.toReversed()],
    ]) {
      const { member, mandates } = normalize(makeActor('PA642868', 'Paul', 'Christophe', ordered));
      expect(member).toMatchObject({
        id: 'PA642868',
        status: 'former',
        first_date: '2024-07-08',
        last_date: '2026-04-06',
        department: 'Nord',
        constituency: '14',
        group_code: 'HOR',
        group_name: 'Horizons & Indépendants',
      });
      expect(mandates.find((m) => m.mandate_id === 'PM843122')?.start_date).toBe('2024-07-07');
      expect(mandates.find((m) => m.mandate_id === 'PM858305')?.start_date).toBe('2024-07-07');
    }
  });

  it('derives place and GP overlap from latestTerm using effective start across orderings', () => {
    const earlier: AnObject = {
      uid: 'PM10',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2024-10-21',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Ain', numDepartement: '01', numCirco: '1' } },
    };
    const later: AnObject = {
      uid: 'PM20',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2026-03-01',
      mandature: { datePriseFonction: '2025-02-01' },
      election: { lieu: { departement: 'Savoie', numDepartement: '73', numCirco: '3' } },
    };
    const earlierGp: AnObject = {
      uid: 'PM11',
      typeOrgane: 'GP',
      dateDebut: '2024-07-19',
      dateFin: '2024-10-21',
      organes: { organeRef: 'PO845407' },
    };
    const laterGp: AnObject = {
      uid: 'PM21',
      typeOrgane: 'GP',
      dateDebut: '2025-02-02',
      dateFin: '2026-03-01',
      organes: { organeRef: 'PO845454' },
    };

    for (const ordered of [
      [earlier, later, earlierGp, laterGp],
      [later, earlier, laterGp, earlierGp],
    ]) {
      const { member, detail } = normalize(makeActor('PA200', 'Jeanne', 'Double', ordered));
      expect(member).toMatchObject({
        status: 'former',
        first_date: '2024-07-08',
        last_date: '2026-03-01',
        department: 'Savoie',
        constituency: '3',
        group_code: 'DEM',
        group_name: 'Les Démocrates',
      });
      expect(detail.department_code).toBe('73');
    }

    /**
     * When the later term has no overlapping GP, earlier term's GP must not bleed through
     * because latestTerm's effective start is 2025-02-01, after earlierGp ended on 2024-10-21.
     */
    const noLaterGp = normalize(
      makeActor('PA201', 'Jeanne', 'SansGroupe', [later, earlier, earlierGp]),
    );
    expect(noLaterGp.member.group_code).toBeNull();
    expect(noLaterGp.member.group_name).toBeNull();
  });

  it('breaks ties by open last, then latest dateFin, then mandate UID regardless of order', () => {
    // Open mandate beats closed mandate with the same effective start.
    const closedSameStart: AnObject = {
      uid: 'PM90',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2025-01-01',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Ain', numDepartement: '01', numCirco: '1' } },
    };
    const openSameStart: AnObject = {
      uid: 'PM10',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: { '@xsi:nil': 'true' },
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Paris', numDepartement: '75', numCirco: '5' } },
    };
    for (const ordered of [
      [closedSameStart, openSameStart],
      [openSameStart, closedSameStart],
    ]) {
      const { member, detail } = normalize(makeActor('PA300', 'Luc', 'Ouvert', ordered));
      expect(member).toMatchObject({
        status: 'current',
        first_date: '2024-07-08',
        last_date: null,
        department: 'Paris',
        constituency: '5',
      });
      expect(detail.department_code).toBe('75');
    }

    // Same effective start, two closed terms: later dateFin wins.
    const earlierEnd: AnObject = {
      uid: 'PM99',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2024-11-01',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Ain', numDepartement: '01', numCirco: '1' } },
    };
    const laterEnd: AnObject = {
      uid: 'PM11',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2025-06-01',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Allier', numDepartement: '03', numCirco: '2' } },
    };
    for (const ordered of [
      [earlierEnd, laterEnd],
      [laterEnd, earlierEnd],
    ]) {
      const { member, detail } = normalize(makeActor('PA301', 'Luc', 'Fin', ordered));
      expect(member).toMatchObject({
        status: 'former',
        first_date: '2024-07-08',
        last_date: '2025-06-01',
        department: 'Allier',
        constituency: '2',
      });
      expect(detail.department_code).toBe('03');
    }

    // Same effective start and same dateFin: higher UID wins deterministically.
    const lowUid: AnObject = {
      uid: 'PM100',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2025-06-01',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Ain', numDepartement: '01', numCirco: '1' } },
    };
    const highUid: AnObject = {
      uid: 'PM200',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2025-06-01',
      mandature: { datePriseFonction: '2024-07-08' },
      election: { lieu: { departement: 'Gironde', numDepartement: '33', numCirco: '4' } },
    };
    for (const ordered of [
      [lowUid, highUid],
      [highUid, lowUid],
    ]) {
      const { member, detail } = normalize(makeActor('PA302', 'Luc', 'Uid', ordered));
      expect(member).toMatchObject({
        department: 'Gironde',
        constituency: '4',
      });
      expect(detail.department_code).toBe('33');
    }
  });

  it('prevents undated mandates from shadowing dated mandates for first_date, last_date, and latestTerm', () => {
    const datedClosed: AnObject = {
      uid: 'PM50',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2024-10-21',
      mandature: { '@xsi:nil': 'true' },
      election: { lieu: { departement: 'Nord', numDepartement: '59', numCirco: '2' } },
    };
    const completelyUndated: AnObject = {
      uid: 'PM99',
      typeOrgane: 'ASSEMBLEE',
    };
    for (const ordered of [
      [completelyUndated, datedClosed],
      [datedClosed, completelyUndated],
    ]) {
      const { member, detail } = normalize(makeActor('PA400', 'Nadia', 'Sparse', ordered));
      expect(member).toMatchObject({
        status: 'former',
        first_date: '2024-07-07',
        last_date: '2024-10-21',
        department: 'Nord',
        constituency: '2',
      });
      expect(detail.department_code).toBe('59');
    }

    const endOnlyMandate: AnObject = {
      uid: 'PM60',
      typeOrgane: 'ASSEMBLEE',
      dateFin: '2025-03-15',
    };
    for (const ordered of [
      [endOnlyMandate, datedClosed],
      [datedClosed, endOnlyMandate],
    ]) {
      const { member } = normalize(makeActor('PA401', 'Nadia', 'EndOnly', ordered));
      expect(member).toMatchObject({
        status: 'former',
        first_date: '2024-07-07',
        last_date: '2025-03-15',
      });
    }

    // Overlapping closed mandates: earlier start ends later -> last_date takes max non-null dateFin.
    const spansLonger: AnObject = {
      uid: 'PM70',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2026-04-06',
      mandature: { datePriseFonction: '2024-07-08' },
    };
    const startsLaterEndsEarlier: AnObject = {
      uid: 'PM71',
      typeOrgane: 'ASSEMBLEE',
      dateDebut: '2024-07-07',
      dateFin: '2025-06-01',
      mandature: { datePriseFonction: '2025-01-24' },
    };
    const overlap = normalize(
      makeActor('PA402', 'Nadia', 'Overlap', [spansLonger, startsLaterEndsEarlier]),
    );
    expect(overlap.member).toMatchObject({
      status: 'former',
      first_date: '2024-07-08',
      last_date: '2026-04-06',
    });
  });
});
