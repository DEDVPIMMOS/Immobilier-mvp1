/**
 * scripts/test-echeance-notes.js — Extraction d'échéance depuis les notes CRM (APPELER).
 *
 * 1. Cas unitaires tirés du CORPUS RÉEL des 88 leads APPELER (relevé 2026-07-15).
 * 2. Tri avant/après : trierFile sur des leads simulés (mêmes règles que la prod).
 */

'use strict';

// --- Mocks injectés AVANT tout require (la section 3, runExtractionPass, écrit dans "prospects").
// Supabase mocké en mémoire : update + filtres eq/is, applique le patch aux lignes injectées.
process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'MOCK_KEY';
const mockRows = []; // lignes "prospects" du scénario courant
const mockSupabase = {
  from(table) {
    const st = { update: null, filters: [] };
    const exec = () => {
      let out = mockRows.filter((r) => st.filters.every(([c, v]) => (r[c] === undefined ? null : r[c]) === v));
      if (st.update) out.forEach((r) => Object.assign(r, st.update));
      return Promise.resolve({ data: out, error: null });
    };
    const api = {
      update(p) { st.update = p; return api; },
      eq(c, v) { st.filters.push([c, v]); return api; },
      is(c, v) { st.filters.push([c, v]); return api; },
      then(res, rej) { exec().then(res, rej); },
    };
    return api;
  },
};
const supabasePath = require.resolve('../src/shared/supabase');
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: { supabase: mockSupabase } };

const { extraireEcheance } = require('../src/modules/snapss/echeance-notes');
const { trierFile, APPELER_MUR_RANK, STATUT_RANK } = require('../src/modules/snapss/trieur');

// [note réelle, date de la note, attendu] — attendu null = "pas clairement datable" (règle d'or).
const CAS = [
  // Mois nommés
  ['Rappel en septembre.', '2026-07-13T16:02:30Z', '2026-09-01'],
  ["D'ici septembre", '2026-07-13T10:00:00Z', '2026-09-01'],
  ['septembre', '2026-06-30T10:00:00Z', '2026-09-01'],
  ['On se rappelle en novembre.', '2026-07-15T10:00:00Z', '2026-11-01'],
  ['Fin novembre', '2026-07-10T10:00:00Z', '2026-11-25'],
  ['Debut septembre', '2026-06-18T10:00:00Z', '2026-09-01'],
  ['rappeler en octobre/novembre.', '2026-07-13T10:00:00Z', '2026-10-01'], // le plus tôt
  ['Debut-mi aout', '2026-06-24T10:00:00Z', '2026-08-01'],
  ['Rappel en fin d\'année décembre. Doit recevoir un récap.', '2026-07-15T13:40:22Z', '2026-12-01'],
  ['interressé après aout', '2026-06-12T10:00:00Z', '2026-09-01'],
  // Mois déjà passé dans l'année → année suivante
  ['rappel en juin', '2026-07-13T10:00:00Z', '2027-06-01'],
  // Relatifs ancrés sur la DATE DE LA NOTE
  ['Doit rappeler dans 2-3 mois.', '2026-07-13T16:02:30Z', '2026-09-13'], // borne basse
  ['À recontacter d\'ici 1 mois je dirais', '2026-06-18T10:00:00Z', '2026-07-18'],
  ['Rdv dans 1 mois, coiffeur independant tres intéressé', '2026-06-17T10:00:00Z', '2026-07-17'],
  ['rappeler dans 15 jours', '2026-06-24T10:00:00Z', '2026-07-09'],
  ['dans 1 ans et demie', '2026-07-08T10:00:00Z', '2028-01-08'],
  // Expressions relatives LONGUES + typos (cas réel Philamande, capture Arthur 2026-07-27)
  ['dabns 1ans et demie', '2026-07-08T10:00:00Z', '2028-01-08'], // typo "dabns" + "1ans" collé
  ['dans 2 ans', '2026-07-08T10:00:00Z', '2028-07-08'],
  ['dans 2 ans et demi', '2026-07-08T10:00:00Z', '2029-01-08'], // > 24 mois : garde-fou étendu à 36
  ['dans un an et demi', '2026-07-08T10:00:00Z', '2028-01-08'], // nombre en lettres
  ['dans deux ans', '2026-07-08T10:00:00Z', '2028-07-08'],
  ['dqns 2 ans', '2026-07-08T10:00:00Z', '2028-07-08'],         // typo AZERTY q/a
  ['dans quelques mois', '2026-07-08T10:00:00Z', '2026-10-08'], // quelques = 3
  ['dans qq mois', '2026-07-08T10:00:00Z', '2026-10-08'],
  ['dans une semaine', '2026-07-08T10:00:00Z', '2026-07-15'],
  ["l'année prochaine", '2026-07-08T10:00:00Z', '2027-01-01'],
  ["l'an prochain", '2026-07-08T10:00:00Z', '2027-01-01'],
  ['rappel l annee prochaine', '2026-07-08T10:00:00Z', '2027-01-01'], // apostrophe perdue
  ['dans 5 ans', '2026-07-08T10:00:00Z', null],                 // > 36 mois → erreur probable, null
  ['a ouvert l annee derniere', '2026-07-08T10:00:00Z', null],  // passé ≠ échéance
  // Semaine / jours de semaine (2026-07-02 = jeudi)
  ['Semaine prochaine', '2026-07-02T10:00:00Z', '2026-07-06'],   // lundi suivant
  ['se rappl debut de semaine pro', '2026-07-09T10:00:00Z', '2026-07-13'],
  ['RDV le mercredi à 10h30.', '2026-07-13T10:00:00Z', '2026-07-15'], // note lundi → mercredi suivant
  ['Mecredi, vers 14h30', '2026-06-18T10:00:00Z', '2026-06-24'], // faute réelle, note jeudi → mercredi suivant
  ['mercredi semaine prochaine', '2026-07-13T10:00:00Z', '2026-07-22'], // lundi → mercredi de la semaine d'après
  // Dates explicites
  ['10/07', '2026-06-24T10:00:00Z', '2026-07-10'],
  ['rappel le 15 septembre', '2026-07-13T10:00:00Z', '2026-09-15'],
  // Année explicite / rentrée
  ['Debut 2027 …', '2026-06-24T10:00:00Z', '2027-01-01'],
  ['on se revoit à la rentrée', '2026-07-13T10:00:00Z', '2026-09-01'],
  // Intra-jour → jour de la note (si la note est vieille → échu → mûr, comportement voulu)
  ["Mohamed n'était pas dispo, rappel dans 15 minutes.", '2026-07-15T12:27:22Z', '2026-07-15'],
  ['Rappel dans une heure', '2026-07-13T10:00:00Z', '2026-07-13'],
  ['a rappl ds 1H30', '2026-07-08T10:00:00Z', '2026-07-08'], // heure seule → jour de la note (rappel intra-jour)
  ['Le prospect doit rappeler tout à l\'heure.', '2026-07-15T10:00:00Z', '2026-07-15'],
  ['17H30', '2026-07-09T10:00:00Z', '2026-07-09'],
  ['fin de journée', '2026-06-29T10:00:00Z', '2026-06-29'],
  ['demain matin', '2026-07-13T10:00:00Z', '2026-07-14'],
  // NON datables → null (JAMAIS de date inventée)
  ['Doit me rappeler', '2026-06-15T10:00:00Z', null],
  ['Veut réfléchir', '2026-06-24T10:00:00Z', null],
  ['pitch fait, regarde ce qui existe sur le marché et reviens vers nous', '2026-07-10T10:00:00Z', null],
  ['attend que sa graphiste finisse de faire son logo', '2026-07-07T10:00:00Z', null],
  ['Pas le bon moment', '2026-06-18T10:00:00Z', null],
  ['recap whatssap', '2026-06-29T10:00:00Z', null],
  ['coiffeur indepedant, 10 clients/semaine. Je dois lui envoyer recap', '2026-07-10T10:00:00Z', null], // "/semaine" ≠ échéance
  ['Stock de carte de fidélité papier (6mois minimum)', '2026-06-23T10:00:00Z', null], // durée, pas un rappel daté
  ['Le prospect est très occupé et souhaite recevoir les informations par écrit.', '2026-07-15T10:00:00Z', null],
  // Le numéro de téléphone dans la note ne doit PAS devenir une date
  ['Pas le bon numéro, le bon est: 01 43 33 42 33. veut qu\'on le recontacte en septembre', '2026-06-09T10:00:00Z', '2026-09-01'],
  // FAUX POSITIFS de la revue adversariale 2026-07-15 : contexte/passé ≠ échéance → null
  ['il ne repond plus depuis janvier', '2026-07-10T10:00:00Z', null],
  ['était en vacances en juin', '2026-07-10T10:00:00Z', null],
  ['a signé chez un concurrent en avril dernier', '2026-07-10T10:00:00Z', null],
  ['boutique ouverte en janvier', '2026-07-10T10:00:00Z', null],
  ['RDV raté mercredi dernier', '2026-07-10T10:00:00Z', null],
  ['fermé le lundi', '2026-07-10T10:00:00Z', null],
  ['appelé lundi, pas de réponse', '2026-07-10T10:00:00Z', null],
  ['il gere 2/3 boutiques', '2026-07-10T10:00:00Z', null],
  ['ouvert 7/7', '2026-07-10T10:00:00Z', null],
  ['note du 12/06 : pas interessé finalement', '2026-07-10T10:00:00Z', null],
  ['a signé en 2025 avec un concurrent', '2026-07-10T10:00:00Z', null],
  ['ouvert de 9h30 à 19h00', '2026-07-10T10:00:00Z', null],
  ['joignable apres 18h30 uniquement', '2026-07-10T10:00:00Z', null],
  ['travaille avec un concurrent en 2024', '2026-07-10T10:00:00Z', null],
  // …mais les vraies échéances proches de ces pièges passent toujours
  ['veut se concentrer sur l\'ouverture pour le moment. Rappel en fin d\'année décembre.', '2026-07-15T10:00:00Z', '2026-12-01'],
  ['flyer à son enseigne à refaire, rappel en septembre', '2026-07-10T10:00:00Z', '2026-09-01'],
  // Cas RÉEL Mac Burger (bug date_relance échue jamais rafraîchie, corrigé 2026-07-21)
  ["pas d'argent car travaux, rappl fin d'année", '2026-07-21T08:22:43.503Z', '2026-12-01'],
];

// Apostrophe COURBE (clavier iPhone) : "d’ici 1 mois" doit matcher "d'ici" (faux négatif réel).
CAS.push(['À recontacter d’ici 1 mois je dirais', '2026-06-18T10:00:00Z', '2026-07-18']);

const NOW = new Date('2026-07-15T20:00:00Z');
let ko = 0;
console.log('--- extraireEcheance (corpus réel) ---');
for (const [note, noteAt, want] of CAS) {
  const got = extraireEcheance(note, noteAt, NOW);
  const ok = got === want;
  if (!ok) ko++;
  console.log(`${ok ? 'OK ' : 'KO '} [${noteAt.slice(0, 10)}] "${note.slice(0, 60)}" → ${got} (attendu ${want})`);
}
if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nExtraction : tous les cas passent.');

// --- Tri avant/après (leads simulés, mêmes règles que la prod) ---
// Mardi 2026-07-15 15h Paris (fenêtre restaurant 14h-18h ouverte).
const now = new Date('2026-07-15T13:00:00Z');
const mk = (id, statut, extra = {}) => ({ id, snapss_id: id, nom_entreprise: id, statut, metier: 'restaurant', created_at: '2026-06-01', ...extra });
const leads = [
  mk('APPELER-sept (note: rappel en septembre)', 'APPELER', { date_relance: '2026-09-01' }), // futur → sorti
  mk('APPELER-echu (note: rappel le 10/07)', 'APPELER', { date_relance: '2026-07-10' }),     // échu → mûr
  mk('APPELER-sans-echeance (note: doit me rappeler)', 'APPELER'),                            // inchangé
  mk('NOUVEAU-jamais-contacte', 'NOUVEAU'),
  mk('NRP_1-hier', 'NRP_1'),
];
console.log('\n--- File AVANT (sans échéances extraites : date_relance ignorée) ---');
const avant = trierFile(leads.map((l) => ({ ...l, date_relance: null })), now);
avant.forEach((l, i) => console.log(`${i + 1}. ${l.id} [${l.statut}]`));
console.log('\n--- File APRÈS (échéances extraites des notes) ---');
const apres = trierFile(leads, now);
apres.forEach((l, i) => console.log(`${i + 1}. ${l.id} [${l.statut}]`));

const noms = apres.map((l) => l.id);
const asserts = [
  // RE-SÉPARATION 2026-07-21 soir : rappel explicite échu = 0.5, DEVANT les NOUVEAU (quasi-RDV).
  ['le rappel explicite (10/07 échu) DEVANT les NOUVEAU', noms.indexOf('APPELER-echu (note: rappel le 10/07)') < noms.indexOf('NOUVEAU-jamais-contacte')],
  ['NOUVEAU devant l\'APPELER sans échéance', noms.indexOf('NOUVEAU-jamais-contacte') < noms.indexOf('APPELER-sans-echeance (note: doit me rappeler)')],
  ['l\'APPELER de septembre est SORTI de la file du jour', !noms.some((n) => n.startsWith('APPELER-sept'))],
  ['rang explicite = 0.5, entre A_CLOSER (0) et NOUVEAU (1)', APPELER_MUR_RANK > STATUT_RANK.A_CLOSER && APPELER_MUR_RANK < STATUT_RANK.NOUVEAU],
];
let ko2 = 0;
console.log('');
for (const [nom, ok] of asserts) { if (!ok) ko2++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}`); }
if (ko2) { console.error(`${ko2} assertions KO`); process.exit(1); }
console.log('\nTri : toutes les assertions passent.');

// --- Fallback par ANCIENNETÉ (famille B, seuil 14 j, rang 1.5 sous les NOUVEAU, lissage 10) ---
const { ATTENTE_RE } = require('../src/modules/snapss/echeance-notes');
const { ANCIENNETE_RANK, ANCIENNETE_LISSAGE_MAX } = require('../src/modules/snapss/trieur');
console.log('\n--- attente ACTIVE (boost) vs tout le reste (resserré Arthur 2026-07-21) ---');
let ko3 = 0;
const chk = (nom, ok) => { if (!ok) ko3++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}`); };
const foldT = (s) => s.toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');
// ACTIVES : quelque chose d'extérieur va se débloquer → remontent
for (const b of ['attend que sa graphiste finisse son logo', 'il attend un devis de son comptable', 'attend de lancer sa boîte', 'en attente du logo', 'doit recevoir un récap']) {
  chk(`ACTIVE: "${b}"`, ATTENTE_RE.test(foldT(b)));
}
// NON actives : à LUI de revenir, ou sa propre démarche → rang APPELER ordinaire, pas de boost
for (const c of ['Doit me rappeler', 'doit me rappl', 'me recontacte potentiellement', 'Veut réfléchir', 'recap whatssap', 'envoyer mail', 'doit en parler à son associé', 'Pas le bon moment']) {
  chk(`PAS boosté: "${c}"`, !ATTENTE_RE.test(foldT(c)));
}
// Négatifs : gérés à la main, jamais boostés
for (const c of ['vraiment pas chaud', 'En vacance, en a marre d\'être déranger', 'Pas attribué']) {
  chk(`PAS boosté (négatif): "${c}"`, !ATTENTE_RE.test(foldT(c)));
}

console.log('\n--- tri : ORDRE FINAL (Arthur 2026-07-21) ---');
const mkA = (id, extra = {}) => mk(id, 'APPELER', extra);
// NOUVEAU < NO_SHOW < APPELER mûr < NRP_1 < (NRP_2 / APPELER ordinaire) < NRP_3 — même métier, in-window.
const leads2 = [
  mk('NRP_3-x', 'NRP_3'),
  mkA('APPELER-ordinaire', {}),
  mk('NRP_2-x', 'NRP_2'),
  mk('NRP_1-x', 'NRP_1'),
  mkA('B-vieille-20j', { note_attente_le: '2026-06-25' }),
  mkA('B-fraiche-5j', { note_attente_le: '2026-07-10' }),   // < 14 j → pas boostée
  mkA('B-tres-vieille-30j', { note_attente_le: '2026-06-15' }),
  mkA('MUR-explicite', { date_relance: '2026-07-10' }),      // échéance échue → rang 3
  mk('NO_SHOW-x', 'NO_SHOW'),
  mk('NOUVEAU-frais', 'NOUVEAU'),
  mk('A_CLOSER-x', 'A_CLOSER'),
];
const file2 = trierFile(leads2, now);
const n2 = file2.map((l) => l.id);
const avantOrdre = (x, y) => n2.indexOf(x) < n2.indexOf(y);
// RE-SÉPARATION (Arthur 2026-07-21 soir) : rappel explicite = 0.5 (quasi-RDV, DEVANT les
// NOUVEAU) ; mûr par ancienneté (déduit) = 3 (sous NO_SHOW, devant NRP_1).
chk('A_CLOSER (0) en tête', n2[0] === 'A_CLOSER-x');
chk('rappel EXPLICITE (0.5) DEVANT les NOUVEAU', avantOrdre('MUR-explicite', 'NOUVEAU-frais'));
chk('NOUVEAU (1) < NO_SHOW (2)', avantOrdre('NOUVEAU-frais', 'NO_SHOW-x'));
chk('NO_SHOW (2) < ancienneté (3)', avantOrdre('NO_SHOW-x', 'B-tres-vieille-30j'));
chk('ancienneté (3) < NRP_1 (4)', avantOrdre('B-vieille-20j', 'NRP_1-x'));
chk('NRP_1 (4) < NRP_2 (5)', avantOrdre('NRP_1-x', 'NRP_2-x'));
chk('NRP_1 (4) < APPELER ordinaire (5)', avantOrdre('NRP_1-x', 'APPELER-ordinaire'));
chk('APPELER ordinaire (5) < NRP_3 (6)', avantOrdre('APPELER-ordinaire', 'NRP_3-x'));
chk('plus vieille note d\'abord dans les anciennetés', avantOrdre('B-tres-vieille-30j', 'B-vieille-20j'));
chk('note < 14 j PAS boostée (rang 5, derrière NRP_1)', avantOrdre('NRP_1-x', 'B-fraiche-5j'));

console.log('\n--- gating date_relance (tâche 3) ---');
const gating = trierFile([
  mkA('GATE-future', { date_relance: '2026-09-01' }),   // future → en réserve, ABSENT
  mkA('GATE-echue', { date_relance: '2026-07-10' }),    // échue → présent, rang mûr
  mkA('GATE-sans-date', {}),                            // null → INCLUS par défaut (rang 5)
], now).map((l) => l.id);
chk('date_relance FUTURE → absent (en réserve jusqu\'à sa date)', !gating.includes('GATE-future'));
chk('date_relance échue → présent (rang mûr)', gating.includes('GATE-echue'));
chk('sans date_relance → INCLUS (jamais exclu faute de donnée)', gating.includes('GATE-sans-date'));

// Lissage : 12 candidats vieux → seulement 10 boostés, les 10 plus vieux.
const beaucoup = Array.from({ length: 12 }, (_, i) => mkA(`B-${i}`, { note_attente_le: `2026-06-${String(10 + i).padStart(2, '0')}` }));
const file3 = trierFile([mk('NRP_1-y', 'NRP_1'), ...beaucoup], now);
const boostes = file3.filter((l) => l.id.startsWith('B-') && file3.indexOf(l) < file3.findIndex((x) => x.id === 'NRP_1-y'));
chk(`lissage : ${ANCIENNETE_LISSAGE_MAX} boostés max (trouvé ${boostes.length})`, boostes.length === ANCIENNETE_LISSAGE_MAX);
chk('les 2 plus récents attendent leur tour', !boostes.some((l) => l.id === 'B-10' || l.id === 'B-11'));
chk('rangs re-séparés : explicite 0.5, ancienneté 3', require('../src/modules/snapss/trieur').APPELER_MUR_RANK === 0.5 && ANCIENNETE_RANK === 3);

if (ko3) { console.error(`${ko3} assertions ancienneté KO`); process.exit(1); }
console.log('\nAncienneté : toutes les assertions passent.');

// --- Section 3 : runExtractionPass — re-vérification des date_relance ÉCHUES (fix 2026-07-21).
// Bug corrigé : une note CRM ajoutée DIRECTEMENT dans Snapss (sans passer par Immos) n'était
// jamais relue tant qu'une vieille date_relance échue restait en place → lead épinglé en tête
// de sprint à vie (cas réel Mac Burger). Supabase + fetch mockés, aucune écriture réelle.
const { runExtractionPass, _resetForTest } = require('../src/modules/snapss/echeance-notes');

const fetchedIds = [];
const detailById = new Map(); // snapss_id → { lead, notes, deal }
global.fetch = async (url) => {
  const id = decodeURIComponent(String(url).split('/leads/')[1] || '');
  fetchedIds.push(id);
  const detail = detailById.get(id) || { lead: {}, notes: [], deal: null };
  return { ok: true, status: 200, json: async () => detail };
};

// Dates du cas RÉEL Mac Burger (relevé 2026-07-21). NB : le garde "pas plus de ~13 mois dans le
// passé" de extraireEcheance rendra ces cas obsolètes vers mi-2027 — mettre alors à jour les dates.
const MB = {
  id: 'uuid-macburger', snapss_id: 'snap-macburger', nom_entreprise: 'Mac Burger', statut: 'APPELER',
  date_relance: '2026-07-19', dernier_appel_at: '2026-07-16T12:53:49.117+00:00',
};
const notesMacBurger = [
  { id: 'n1', action: "pas d'argent car travaux, rappl fin d'année", createdAt: '2026-07-21T08:22:43.503Z' },
  { id: 'n2', action: "Rappel dans 3 jours car son associé n'est pas revenu.", createdAt: '2026-07-16T12:53:50.495Z' },
  { id: 'n3', action: 'Statut → APPELER (partenaire)', createdAt: '2026-07-16T12:53:49.610Z' },
];

async function scenario(nom, lead, notes, checks) {
  _resetForTest();
  fetchedIds.length = 0;
  mockRows.length = 0;
  mockRows.push({ ...lead });
  detailById.clear();
  detailById.set(lead.snapss_id, { lead: {}, notes, deal: null });
  const patches = [];
  const res = await runExtractionPass(null, [lead], (leadId, patch) => patches.push({ leadId, patch }));
  console.log(`\n[${nom}] résultat passe :`, JSON.stringify(res), '| ligne :', JSON.stringify(mockRows[0].date_relance));
  checks(res, mockRows[0], patches);
}

let ko4 = 0;
const chk4 = (nom, ok) => { if (!ok) ko4++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}`); };

(async () => {
  console.log('\n--- runExtractionPass : re-vérification des date_relance échues (cas Mac Burger) ---');

  // A. Cas Mac Burger EXACT : note du 21/07 plus récente que le dernier appel (16/07) →
  //    la date échue 2026-07-19 est REMPLACÉE par fin d'année (2026-12-01).
  await scenario('Mac Burger', MB, notesMacBurger, (res, row, patches) => {
    chk4('date_relance 2026-07-19 (échue) → 2026-12-01 (fin d\'année)', row.date_relance === '2026-12-01');
    chk4('comptée comme REMPLACÉE', res.remplacees === 1 && res.annulees === 0);
    chk4('cache trieur patché avec la nouvelle date', patches.some((p) => p.patch.date_relance === '2026-12-01'));
  });

  // B. Note plus récente SANS échéance datable → date échue PÉRIMÉE → NULL (pas de date inventée,
  //    pas de plantage) : le lead retombe au rang APPELER ordinaire.
  await scenario('note sans date → NULL',
    { ...MB, id: 'uuid-b', snapss_id: 'snap-b' },
    [{ id: 'nb', action: 'veut réfléchir, à voir', createdAt: '2026-07-21T09:00:00Z' }],
    (res, row, patches) => {
      chk4('date_relance échue → NULL (aucune date exploitable dans la nouvelle note)', row.date_relance === null);
      chk4('comptée comme ANNULÉE', res.annulees === 1 && res.remplacees === 0);
      chk4('cache trieur patché à null', patches.some((p) => p.patch.date_relance === null));
    });

  // C. Dernière note CONSOMMÉE (posée par Immos ~2 s après dernier_appel_at, tolérance 5 min) →
  //    la date en place (potentiellement dictée au vocal) n'est JAMAIS touchée.
  await scenario('note consommée (tolérance 5 min)',
    { ...MB, id: 'uuid-c', snapss_id: 'snap-c' },
    [{ id: 'nc', action: "Rappel dans 3 jours car son associé n'est pas revenu.", createdAt: '2026-07-16T12:53:50.495Z' }],
    (res, row) => {
      chk4('date dictée préservée (note d\'Immos ignorée)', row.date_relance === '2026-07-19');
      chk4('aucune écriture', res.remplacees === 0 && res.annulees === 0);
    });

  // D. Note plus récente redonnant la MÊME date → aucune écriture (re-vérification idempotente).
  await scenario('idempotent (même date)',
    { ...MB, id: 'uuid-d', snapss_id: 'snap-d' },
    [{ id: 'nd', action: 'rappel le 19/07', createdAt: '2026-07-18T10:00:00Z' }],
    (res, row) => {
      chk4('même échéance → rien à écrire', row.date_relance === '2026-07-19' && res.remplacees === 0);
    });

  // E. Comportement HISTORIQUE intact : APPELER sans date_relance → extraction initiale.
  await scenario('extraction initiale (date_relance null)',
    { ...MB, id: 'uuid-e', snapss_id: 'snap-e', date_relance: null, dernier_appel_at: null },
    [{ id: 'ne', action: 'rappeler en septembre', createdAt: '2026-07-20T10:00:00Z' }],
    (res, row) => {
      chk4('extraction initiale inchangée (null → 2026-09-01)', row.date_relance === '2026-09-01' && res.extracted === 1);
    });

  // F. date_relance FUTURE → PAS re-fetchée (économie d'API : re-vérifiée quand elle arrivera
  //    à échéance). G. RDV_PRIS "jour seul" (date_relance partagée, décision Arthur 2026-07-21)
  //    → JAMAIS touché par la passe (réservée aux APPELER).
  _resetForTest();
  fetchedIds.length = 0;
  mockRows.length = 0;
  const futur = { ...MB, id: 'uuid-f', snapss_id: 'snap-f', date_relance: '2027-01-15' };
  const rdvJourSeul = { ...MB, id: 'uuid-g', snapss_id: 'snap-g', statut: 'RDV_PRIS', date_relance: '2026-07-19' };
  mockRows.push({ ...futur }, { ...rdvJourSeul });
  await runExtractionPass(null, [futur, rdvJourSeul], () => {});
  chk4('date_relance future → pas de fetch (re-vérifiée à échéance)', !fetchedIds.includes('snap-f'));
  chk4('RDV_PRIS jour-seul → jamais touché par la passe', !fetchedIds.includes('snap-g') && mockRows[1].date_relance === '2026-07-19');

  // Tri : avec sa nouvelle date 2026-12-01 (future), Mac Burger SORT de la file du jour.
  const fileApres = trierFile([{ ...MB, date_relance: '2026-12-01' }], new Date('2026-07-21T15:00:00Z'));
  chk4('Mac Burger (date_relance 2026-12-01) SORT de la file du jour', fileApres.length === 0);

  if (ko4) { console.error(`\n${ko4} assertions runExtractionPass KO`); process.exit(1); }
  console.log('\nrunExtractionPass : toutes les assertions passent.');
  process.exit(0);
})().catch((e) => { console.error('Section 3 KO:', e); process.exit(1); });
