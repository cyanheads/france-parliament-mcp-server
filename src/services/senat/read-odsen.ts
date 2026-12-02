/**
 * @fileoverview Normalize Sénat rosters, mandate history, and committee and group roles.
 * @module services/senat/read-odsen
 */
import { createReadStream } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import {
  batch,
  type SourceBatch,
  type SourceInput,
  type SourceRow,
  type Table,
} from '../parliament/source-contract.js';
import { readSourceText } from '../parliament/source-text.js';

const odsen = z.object({
  results: z.array(z.record(z.string(), z.string().nullable())),
});
type RawRow = z.infer<typeof odsen>['results'][number];

function day(value: string | null | undefined) {
  return value?.slice(0, 10).replaceAll('/', '-') || null;
}

function required(value: string | null | undefined, field: string): string {
  if (!value?.trim()) throw new Error(`Missing required ODSEN field ${field}.`);
  return value.trim();
}

function* rows<T extends Table>(
  input: SourceInput,
  table: T,
  values: SourceRow<T>[],
): Generator<SourceBatch> {
  for (let start = 0; start < values.length; start += 500) {
    input.signal.throwIfAborted();
    yield batch(input, table, values.slice(start, start + 500)) as SourceBatch;
  }
}

function members(records: RawRow[]): SourceRow<'members'>[] {
  return records.map((row) => {
    const id = required(row.Matricule, 'Matricule').toUpperCase();
    const firstname = required(row.Prenom_usuel, 'Prenom_usuel');
    const lastname = required(row.Nom_usuel, 'Nom_usuel');
    if (row.Etat !== 'ACTIF' && row.Etat !== 'ANCIEN')
      throw new Error('Unknown ODSEN member status.');
    const slug = `${lastname} ${firstname}`
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '_');
    // Third Republic matricules use the Sénat's historical biography directory.
    const directory = id.endsWith('R3') ? 'senateur-3eme-republique' : 'senateur';
    return {
      id,
      chamber: 'senat',
      name: `${firstname} ${lastname}`,
      status: row.Etat === 'ACTIF' ? 'current' : 'former',
      group_name: row.Groupe_politique ?? null,
      department: row.Circonscription ?? null,
      constituency: row.Circonscription ?? null,
      senate_hint: id,
      official_url: `https://www.senat.fr/${directory}/${slug}${id.toLowerCase()}.html`,
      detail: JSON.stringify({
        civility: row.Qualite,
        birth_date: day(row.Date_naissance),
        death_date: day(row.Date_de_deces),
        profession_category: row.Categorie_professionnelle,
        profession: row.Description_de_la_profession,
        pcs_insee: row.PCS_INSEE,
        group_role: row.Type_d_app_au_grp_politique,
        standing_committee: row.Commission_permanente,
        bureau_role: row.Fonction_au_Bureau_du_Senat,
      }),
    };
  });
}

function mandates(records: RawRow[]): SourceRow<'mandates'>[] {
  return records.map((row) => ({
    chamber: 'senat',
    member_id: required(row.Matricule, 'Matricule').toUpperCase(),
    mandate_id: required(row.Identifiant_mandat, 'Identifiant_mandat'),
    kind: 'senator',
    start_date: day(row.Date_de_debut_de_mandat),
    end_date: day(row.Date_de_fin_de_mandat),
    detail: JSON.stringify({
      election_date: day(row.Date_d_election),
      start_year: row.Annee_de_debut_de_mandat,
      end_year: row.Annee_de_fin_de_mandat,
      start_cause: row.Motif_debut_de_mandat,
      end_cause: row.Motif_fin_de_mandat,
      comment: row.Commentaire,
    }),
  }));
}

function* memberships(
  input: SourceInput,
  records: RawRow[],
  groups: boolean,
): Generator<SourceBatch> {
  const organs = new Map<string, SourceRow<'organs'>>();
  const groupRefs = new Map<string, SourceRow<'reference_values'>>();
  const values: SourceRow<'memberships'>[] = [];
  for (const row of records) {
    const member = required(row.Matricule, 'Matricule').toUpperCase();
    const name = groups
      ? required(row.Nom_court_du_groupe_politique, 'Nom_court_du_groupe_politique')
      : row.Nom_commission?.trim() || null;
    const type = groups ? 'Groupe politique' : required(row.Type_commission, 'Type_commission');
    const label = name ?? type;
    const kind = groups
      ? 'group'
      : /^délégation/i.test(label) || /^délégation/i.test(type)
        ? 'delegation'
        : 'committee';
    const organ = groups
      ? required(row.Code_du_groupe_politique, 'Code_du_groupe_politique')
      : name && `odsen:${type}:${name}`;
    const membership = groups
      ? required(row.Id_appartenance, 'Id_appartenance')
      : required(row.Id_d_appartenance, 'Id_d_appartenance');
    const role = groups ? row.Id_fonction_occupee : row.Id_de_fonction;
    const start = day(groups ? row.Date_de_debut_d_appartenance : row.Debut_d_appartenance);
    const end = day(groups ? row.Date_de_fin_d_appartenance : row.Fin_d_appartenance);
    const roleStart = day(groups ? row.Date_de_debut_de_la_fonction : row.Debut_de_fonction);
    const roleEnd = day(groups ? row.Date_de_fin_de_la_fonction : row.Fin_de_fonction);
    if (organ && !organs.has(organ))
      organs.set(organ, {
        id: organ,
        chamber: 'senat',
        label,
        kind,
        detail: JSON.stringify({ type }),
      });
    if (groups && organ && !end)
      groupRefs.set(organ, { chamber: 'senat', topic: 'groups', code: organ, label });
    values.push({
      chamber: 'senat',
      member_id: member,
      membership_id: role ? `${membership}:${role}` : membership,
      kind,
      organ_id: organ,
      label,
      role: (groups ? row.Nom_court_fonction : row.Fonction)?.trim() || null,
      start_date: start,
      end_date: end,
      detail: JSON.stringify({
        membership_id: membership,
        role_id: role,
        role_start_date: roleStart,
        role_end_date: roleEnd,
        type,
        name,
      }),
    });
  }
  yield* rows(input, 'organs', [...organs.values()]);
  yield* rows(input, 'memberships', values);
  yield* rows(input, 'reference_values', [...groupRefs.values()]);
}

/** Parse and normalize one bounded ODSEN roster export. */
export async function* readOdsen(input: SourceInput): AsyncGenerator<SourceBatch> {
  const { results } = odsen.parse(
    JSON.parse(
      await readSourceText(
        createReadStream(input.path, { signal: input.signal }),
        64 * 1024 ** 2,
        'ODSEN export',
      ),
    ),
  );
  if (!results.length) throw new Error('Empty ODSEN export.');
  switch (input.sourceId) {
    case 'sn-general':
      yield* rows(input, 'members', members(results));
      return;
    case 'sn-elusen':
      yield* rows(input, 'mandates', mandates(results));
      return;
    case 'sn-histogroupes':
      yield* memberships(input, results, true);
      return;
    case 'sn-coms':
      yield* memberships(input, results, false);
      return;
    default:
      throw new Error('Unsupported ODSEN source.');
  }
}
