/** @fileoverview Minimal PostgreSQL dumps using official COPY table and column names. */
import { archive } from './archive-fixture.js';

type CopyRow = Record<string, string>;
type CopyTable = [columns: string, ...rows: CopyRow[]];

function copyDump(encoding: 'UTF8' | 'LATIN1', tables: Record<string, CopyTable>) {
  const blocks = [`SET client_encoding = '${encoding}';`];
  for (const [name, [fields, ...rows]] of Object.entries(tables)) {
    const columns = fields.split(' ');
    const quoted = columns.map((field) => `"${field}"`);
    blocks.push(
      `CREATE TABLE public.${name} (`,
      columns
        .map((field) => `  "${field}" ${field === 'senmat' ? 'character(8)' : 'text'}`)
        .join(',\n'),
      ');',
      `COPY public.${name} (${quoted.join(', ')}) FROM stdin;`,
      ...rows.map((row) => columns.map((column) => row[column] ?? '\\N').join('\t')),
      '\\.',
    );
  }
  return Buffer.from(`${blocks.join('\n')}\n`, encoding === 'UTF8' ? 'utf8' : 'latin1');
}

export function doslegArchive(includeResolution = false) {
  return archive({
    'dosleg.sql': copyDump('UTF8', {
      loi: [
        'loicod typloicod etaloicod signet loiint loient loitit loiintori loititjo numero urgence url_jo loinumjo loidatjo date_loi url_jo2 loinumjo2 loidatjo2 url_jo3 loinumjo3 loidatjo3 deccoccod deccocurl num_decision date_decision doscocurl loicodmai loinoudelibcod motionloiorigcod objet url_ordonnance saisine_date saisine_par url_an url_presart signetalt orgcod proaccdat proaccoppdat retproaccdat en_clair_url en_clair_image en_clair_chapo',
        {
          loicod: '10',
          signet: 'pjl26-017',
          loiint: 'Projet de démonstration',
          typloicod: 'pjl',
          etaloicod: '01',
        },
        { loicod: '11', loiint: 'Dossier sans signet' },
        ...(includeResolution
          ? [
              {
                loicod: '12',
                signet: 'ppre26-018',
                loiint: 'Résolution européenne',
                typloicod: 'ppre',
                etaloicod: '04',
                date_loi: '2026-10-08',
                loidatjo: '2026-10-09',
                loinumjo: '200',
              },
            ]
          : []),
      ],
      lecture: ['lecidt loicod typleccod leccom', { lecidt: '20', loicod: '10', typleccod: '1' }],
      lecass: [
        'lecassidt lecidt codass ordreass sesann ptlnum ptlurl ptlnumcpl ptlnot ptlurl2 ptlnot2 ptlurl3 ptlnot3 ptlnumcpl2 ptlnumcpl3 lecassame lecassameses orgcod loiintmod reucom debatsurl depot_only lecassamedat lecassamecomdat orippr libppr sesppr ptlurlcom aliasppr lecassamecom lecassamesescom ptlnumcom lecassameado lecassameadodat lecassameadoses lecassamecomado lecassamecomadodat lecassamecomadoses',
        {
          lecassidt: '30',
          lecidt: '20',
          codass: 'S',
          ordreass: '1',
          lecassame: '17',
          lecassameses: '2026',
        },
      ],
      texte: [
        'texcod texnum sesann numerobis txtoritxtdat texdatsea oritxtcod typtxtcod typurl url2 url3 url4 url2txt url3txt url4txt reserve_comspe datrejet_disc_immediate texace url_cnen texurl orgcod lecassidt',
        {
          texcod: '40',
          texnum: '17',
          sesann: '2026',
          txtoritxtdat: '2026-10-02',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '38',
          texurl: 'pjl26-017.html',
        },
        {
          texcod: '41',
          texnum: '17',
          sesann: '2026',
          txtoritxtdat: '2026-10-04',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '7',
          texurl: 'tas26-017.html',
        },
        {
          texcod: '42',
          texnum: '42',
          sesann: '1995',
          txtoritxtdat: '1995-11-10',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '7',
          texurl: '1995-1996/ta1995_1996_0042.pdf',
        },
        {
          texcod: '43',
          texnum: '41',
          sesann: '1996',
          txtoritxtdat: '1996-11-12',
          lecassidt: '30',
          typurl: '0',
          oritxtcod: '2',
        },
        {
          texcod: '44',
          texnum: '141',
          sesann: '1998',
          txtoritxtdat: '1998-11-12',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '7',
          texurl: 'pjl98-141.html',
        },
        {
          texcod: '45',
          texnum: '48',
          sesann: '1997',
          txtoritxtdat: '1997-11-12',
          lecassidt: '30',
          typurl: 'E',
          oritxtcod: '7',
          texurl: 'https://www.assemblee-nationale.fr/11/ta/ta0048.asp',
        },
        {
          texcod: '46',
          texnum: '0',
          sesann: '2020',
          txtoritxtdat: '2020-11-12',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '8',
          texurl: 'ppl20-000.html',
        },
        {
          texcod: '47',
          texnum: '-1',
          sesann: '2021',
          txtoritxtdat: '2021-11-12',
          lecassidt: '30',
          typurl: '0',
          oritxtcod: '1',
        },
        {
          texcod: '48',
          texnum: '18',
          sesann: '2026',
          txtoritxtdat: '2026-10-04',
          lecassidt: '30',
          typurl: 'I',
          oritxtcod: '7',
          texurl: 'leg/tas26-018.html',
        },
        {
          texcod: '49',
          texnum: '22',
          sesann: '2026',
          txtoritxtdat: '2026-10-04',
          lecassidt: '30',
          typurl: 'E',
          oritxtcod: '7',
          texurl: 'https://www.senat.fr/leg/tas26-022.html',
        },
      ],
      texte_ancien: [
        'id origine sesann rectifie lecture statut urgence article_type type_texte fichier numero date_effet libelle',
        {
          id: '119580000',
          origine: 'TA',
          sesann: '1958',
          numero: '0',
          date_effet: '1958-10-01',
          type_texte: 'Texte adopté',
          libelle: 'Ancien TA',
          fichier: '/leg/1958-1959/ta1958_1959_0000.pdf',
        },
        {
          id: '119720312',
          origine: 'IM',
          sesann: '1972',
          numero: '312',
          date_effet: '1972-11-15',
          type_texte: 'Projet de loi',
          libelle: 'Ancien IM',
          fichier: 'leg/1972-1973/i1972_1973_0312.pdf',
        },
      ],
      doc: [
        'docidt typdoccod docnum sesann lecidt docdat date_depot docdatsea docint doctitcou docurl',
      ],
      auteur: [
        'autcod autmat prenom nomuse',
        { autcod: '1', autmat: '01001A', prenom: 'André', nomuse: 'Fictif' },
        { autcod: '2', prenom: 'Zoé', nomuse: 'Exemple' },
      ],
      ecr: [
        'typedoc texcod ecrnumtri rapcod docidt autcod signataire ecrqua',
        { typedoc: 'T', texcod: '40', ecrnumtri: '1', autcod: '1' },
        { typedoc: 'T', texcod: '40', ecrnumtri: '2', autcod: '2' },
      ],
      rap: [
        'rapcod sesann coddenrap rapnum raptom rapfac rapann rapvol raptitcou raptil url2 url3 url4 url2txt url3txt url4txt date_depot rapnuman numerobis rapsoustit rapdatsea depot_only rapurl typurl',
      ],
      lecassrap: ['lecassidt lecassrapord rapcod'],
      date_seance: [
        'code lecidt date_s statut',
        { code: '50', lecidt: '30', date_s: '2026-10-03' },
      ],
      evtsea: ['evtseacle typevtcod evtseadat loicod lecassidt'],
      docsea: ['evtseacle docseaord docseaurl docseaurltxt docseaurlava docseaurlapr'],
      typevtsea: ['typevtcod typevtlib'],
      etaloi: ['etaloicod etaloilib'],
      typloi: [
        'typloicod typloilib groupe',
        { typloicod: 'pjl', typloilib: 'Projet de loi', groupe: 'pjl' },
        { typloicod: 'ppre', typloilib: 'Résolution européenne', groupe: 'ppr' },
      ],
      typlec: [
        'typleccod typleclib typlecord',
        { typleccod: '1', typleclib: 'Première lecture', typlecord: '1' },
      ],
      typdoc: ['typdoccod typdoclib'],
      oritxt: ['oritxtcod oritxtlib oriordre'],
      org: [
        'orgcod typorgcod orgnom orglibcou orglibaff codass orgurl senorgcod orgliblon orgdatdeb orgdatfin',
      ],
      typorg: ['typorgcod typorglib'],
      ass: ['codass libass', { codass: 'S', libass: 'Sénat' }],
      orippr: ['oripprcod oripprlib'],
      rolsig: ['signataire rolsiglib'],
      scr: [
        'sesann scrnum code scrdat scrdateff scrpou scrcon scrsuf scrvot scrmaj scrpousea scrconsea scrsufsea scrvotsea scrmajsea scrjso scrint soslib scrbaspag',
        {
          sesann: '2026',
          scrnum: '1',
          code: '50',
          scrdat: '2026-10-03',
          scrpou: '1',
          scrcon: '0',
          scrsuf: '1',
          scrvot: '2',
          scrint: 'Amendement 7',
        },
      ],
      votsen: [
        'sesann scrnum senmat posvotcod senmatdel stavotidt titsencod votsenmar',
        { sesann: '2026', scrnum: '1', senmat: '01001A  ', posvotcod: '1', senmatdel: '01002B' },
        { sesann: '2026', scrnum: '404', senmat: '01001A', posvotcod: '2' },
      ],
      corscr: [
        'sesann scrnum corscrord corscrtxt corscrurl',
        { sesann: '2026', scrnum: '1', corscrord: '1', corscrtxt: 'Correction\\tavec tabulation' },
      ],
      posvot: ['posvotcod posvotlib', { posvotcod: '1', posvotlib: 'Pour' }],
      stavot: ['stavotidt stavotlib'],
      amescr: ['sesann scrnum amescrnum', { sesann: '2026', scrnum: '1', amescrnum: '7' }],
    }),
  });
}

export function ameliArchive() {
  const common = { txtid: '60', subid: '1', datdep: '2026-10-02', sorid: 'A' };
  return archive({
    'var/opt/opendata/ameli.sql': copyDump('LATIN1', {
      amd: [
        'id subid amdperid motid etaid nomentid sorid avcid avgid irrid txtid opmid ocmid ideid discomid num rev typ datdep obs ord autext subpos mot numabs subidder libgrp alinea accgou colleg typrectid motposexa irrlo1113valid irrsaisiepar dis obj',
        {
          ...common,
          id: '71',
          num: '7',
          rev: '1',
          dis: '<p>Crédit–test \\200</p>'.replace('–', '\x96'),
          obj: 'Exposé\\navec tabulation\\tfinale',
        },
        { ...common, id: '72', num: '8', rev: '0', amdperid: '71', dis: 'Sous-amendement' },
        ...Array.from({ length: 127 }, (_, index) => ({
          ...common,
          id: String(1000 + index),
          num: String(100 + index),
          rev: '0',
        })),
        { ...common, id: '1110351', num: '210', rev: '0', sorid: 'S' },
        { ...common, id: '1110352', num: '211', rev: '0', sorid: 'S', irrlo1113valid: 'I' },
        { ...common, id: '1110353', num: '212', rev: '0', sorid: '5' },
        { ...common, id: '1110354', num: '213', rev: '0', sorid: '6' },
      ],
      amdsen: [
        'amdid rng senid grpid prenomuse nomuse',
        { amdid: '71', rng: '0', senid: '80', grpid: '90', prenomuse: 'André', nomuse: 'Fictif' },
        { amdid: '71', rng: '1', senid: '81', grpid: '90', prenomuse: 'Zoé', nomuse: 'Exemple' },
        { amdid: '999', rng: '0', senid: '80' },
      ],
      txt_ameli: [
        'id natid lecid sesinsid sesdepid fbuid num int inl urg dis secdel loifin loifinpar txtamd datdep datado numado txtexa pubdellim numabs libdelim libcplnat doslegsignet proacc txttyp ordsnddelib txtetaid fusderid fusder fusderord fusdertyp',
        {
          id: '60',
          sesdepid: '1',
          sesinsid: '1',
          numabs: '17',
          doslegsignet: 'PJL26-017',
          txttyp: 'S',
        },
      ],
      sen_ameli: [
        'entid mat prenomuse nomuse',
        { entid: '80', mat: '01001A', prenomuse: 'André', nomuse: 'Fictif' },
        { entid: '81', mat: '01002B', prenomuse: 'Zoé', nomuse: 'Exemple' },
      ],
      sub: ['id lic lib typid', { id: '1', lic: 'Article 1', typid: '1' }],
      ses: ['id ann lil', { id: '1', ann: '2026', lil: '2026-2027' }],
      sor: [
        'id lib cod',
        { id: 'A', lib: 'Adopté', cod: 'A' },
        { id: 'S', lib: 'Tombé', cod: 'S' },
        { id: '5', lib: 'Satisfait ou sans objet', cod: 'SO' },
        { id: '6', lib: '', cod: 'NE' },
      ],
      irr: ['id libirr cod lilmin par'],
      grppol_ameli: ['entid cod libcou', { entid: '90', cod: 'GEX', libcou: 'Groupe exemple' }],
      ent: ['id typ'],
      gvt: ['entid pre nom tit'],
      com_ameli: ['entid lil'],
      typrect: ['id lib'],
      nat: ['id lib'],
      lec_ameli: ['id lecpreid lib'],
      avicom: ['id lib'],
      avigvt: ['id lib'],
      typsub: ['id lib', { id: '1', lib: 'Article' }],
      mot: ['id lib'],
    }),
  });
}
