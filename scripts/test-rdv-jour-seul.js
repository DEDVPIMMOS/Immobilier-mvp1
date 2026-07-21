/**
 * scripts/test-rdv-jour-seul.js — Règle 0a : un JOUR PRÉCIS convenu, avec ou sans heure = RDV_PRIS.
 *
 * 1. Unitaires trieur (sans réseau) : RDV_PRIS "jour seul" (date_relance, rdv_datetime null)
 *    dû à partir de son jour, absent avant, épinglé après, jamais d'heure inventée.
 * 2. --live (Groq réel, analyze.js, appels espacés 25 s) :
 *    "rappelez-moi mercredi" → RDV_PRIS + date_relance (pas d'heure) ;
 *    "à rappeler" → APPELER ; "mardi 14h" → RDV_PRIS + rdv_datetime.
 */

'use strict';

require('dotenv').config();
const { trierFile } = require('../src/modules/snapss/trieur');

let ko = 0;
const check = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${detail ? ` (${detail})` : ''}`); };

// Mardi 2026-07-21 15h Paris (13h UTC)
const now = new Date('2026-07-21T13:00:00Z');
const mk = (id, extra = {}) => ({ id, snapss_id: id, nom_entreprise: id, statut: 'RDV_PRIS', metier: 'restaurant', created_at: '2026-06-01', rdv_datetime: null, date_relance: null, ...extra });

console.log('--- trieur : RDV_PRIS jour seul ---');
const leads = [
  mk('JOUR-AUJOURDHUI', { date_relance: '2026-07-21' }),
  mk('JOUR-DEMAIN', { date_relance: '2026-07-22' }),
  mk('JOUR-HIER-jamais-traite', { date_relance: '2026-07-20' }),
  mk('HORAIRE-DEMAIN-14h', { rdv_datetime: '2026-07-22T14:00' }),
  mk('HORAIRE-AUJOURDHUI-14h-passe', { rdv_datetime: '2026-07-21T14:00' }),
  mk('SANS-RIEN', {}),
  { id: 'NRP-temoin', snapss_id: 'x', nom_entreprise: 'x', statut: 'NRP_1', metier: 'restaurant', created_at: '2026-06-01' },
];
const file = trierFile(leads, now);
const ids = file.map((l) => l.id);
check('jour seul AUJOURD\'HUI → dû (en tête)', ids.includes('JOUR-AUJOURDHUI'));
check('jour seul DEMAIN → ABSENT', !ids.includes('JOUR-DEMAIN'));
check('jour seul HIER jamais traité → épinglé', ids.includes('JOUR-HIER-jamais-traite'));
check('RDV horodaté DEMAIN 14h → ABSENT (fix tâche 1 conservé)', !ids.includes('HORAIRE-DEMAIN-14h'));
check('RDV horodaté AUJOURD\'HUI 14h (passé à 15h) → dû', ids.includes('HORAIRE-AUJOURDHUI-14h-passe'));
check('RDV_PRIS sans aucune date → absent (comportement historique, documenté)', !ids.includes('SANS-RIEN'));
check('interruptions avant la base', ids.indexOf('JOUR-AUJOURDHUI') < ids.indexOf('NRP-temoin'));
const ordreInterruptions = ids.filter((i) => i.startsWith('JOUR-') || i.startsWith('HORAIRE-'));
check('tri chrono : hier < aujourd\'hui-jour-seul < aujourd\'hui-14h', JSON.stringify(ordreInterruptions) === JSON.stringify(['JOUR-HIER-jamais-traite', 'JOUR-AUJOURDHUI', 'HORAIRE-AUJOURDHUI-14h-passe']), ordreInterruptions.join(' < '));

if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nUnitaires trieur OK.');

if (!process.argv.includes('--live')) process.exit(0);

const { analyzeTranscript } = require('../src/modules/calls/analyze');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utt = (t) => [{ speaker: 0, transcript: t }];

(async () => {
  const ref = new Date(); // les jours relatifs se résolvent sur aujourd'hui réel
  const cas = [
    {
      nom: '"rappelez-moi mercredi" (jour convenu, SANS heure)',
      vocal: "Alors j'ai eu Karim du restaurant Le Palmier, il était pressé, il m'a dit rappelez-moi mercredi. Voilà.",
      attendu: (a) => a.statut_detecte === 'RDV_PRIS' && a.rdv_datetime === null && /^\d{4}-\d{2}-\d{2}$/.test(a.date_relance || ''),
      detail: (a) => `statut=${a.statut_detecte} rdv=${a.rdv_datetime} relance=${a.date_relance}`,
    },
    {
      nom: '"à rappeler" (aucun jour précis)',
      vocal: "J'ai eu Sophie de l'institut Belle Vie, elle est intéressée mais là c'est pas le moment, elle est à rappeler. C'est tout.",
      attendu: (a) => a.statut_detecte === 'APPELER',
      detail: (a) => `statut=${a.statut_detecte} rdv=${a.rdv_datetime} relance=${a.date_relance}`,
    },
    {
      nom: '"mardi 14h" (jour + heure)',
      vocal: "Nickel, j'ai eu Marc du garage Autoplus, on s'est calé un rendez-vous mardi à 14h pour la démo.",
      attendu: (a) => a.statut_detecte === 'RDV_PRIS' && /^\d{4}-\d{2}-\d{2}T14:00/.test(a.rdv_datetime || ''),
      detail: (a) => `statut=${a.statut_detecte} rdv=${a.rdv_datetime}`,
    },
  ];
  for (const c of cas) {
    const a = await analyzeTranscript(utt(c.vocal), ref);
    if (!a) { console.error(`KO  ${c.nom} (analyse null)`); process.exit(1); }
    check(c.nom, c.attendu(a), c.detail(a));
    await sleep(25000);
  }
  if (ko) { console.error(`\n${ko} cas live KO`); process.exit(1); }
  console.log('\nLive OK.');
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
