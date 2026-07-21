/**
 * scripts/test-recap-annuel.js — Deux prix par palier : mensuel (défaut) vs annuel (sur demande).
 *
 * 1. Unitaires (sans réseau) : catalogue, buildOffreData, détection "annuel" de la commande.
 * 2. --live (Groq réel, appels espacés 25 s) :
 *    - recap plan de base PAR DÉFAUT → doit dire 35 €, PAS 29 €.
 *    - recap avec demande EXPLICITE de l'annuel → doit dire 29 € (et parler d'engagement).
 */

'use strict';

require('dotenv').config();
const catalog = require('../src/data/snapss-catalog');
const { buildOffreData } = require('../src/modules/snapss/redaction');
const { verifierPrix } = require('../src/modules/snapss/retouche');

let ko = 0;
const check = (nom, ok, detail) => { if (!ko && !ok) ko++; else if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${detail ? ` (${detail})` : ''}`); };

console.log('--- catalogue : deux prix par palier ---');
check('palier de base = 35 € mensuel', catalog.paliers[35] && catalog.paliers[35].prix === 35);
check('palier de base annuel = 29 €', catalog.paliers[35].prixAnnuel === 29);
check('59→49, 107→89, 599→499', catalog.paliers[59].prixAnnuel === 49 && catalog.paliers[107].prixAnnuel === 89 && catalog.paliers[599].prixAnnuel === 499);
check('plan par défaut = 35', catalog.reglesClosing.planParDefaut === 35);

console.log('\n--- buildOffreData ---');
const def = buildOffreData([], false);
check('défaut : prix affiché 35, pas d\'annuel', def.litePaliers[0].prix === 35 && def.annuel === false);
const ann = buildOffreData([], false, true);
check('annuel : prix affiché 29', ann.litePaliers[0].prix === 29 && ann.annuel === true);
const ann59 = buildOffreData([59], false, true);
check('annuel 59 : prix 49, option app conservée (seuil sur le mensuel)', ann59.litePaliers[0].prix === 49 && !!ann59.appOption);

console.log('\n--- détection de la demande annuelle (commande) ---');
const { annuelDemande, plansMentioned } = require('../src/modules/snapss/redaction-command');
check('"recap pour X" → PAS annuel', annuelDemande('recap pour Magali du café du centre') === false);
check('"intéressé par l\'annuel" → annuel', annuelDemande('recap pour Magali, il est intéressé par l\'annuel') === true);
check('prix annuel cité ("à 29") → annuel', annuelDemande('recap de l\'offre à 29 pour Magali') === true);
check('"à 29" → palier 35 forcé', JSON.stringify(plansMentioned('recap à 29 pour Magali')) === JSON.stringify([35]));
check('"à 35" → palier 35, pas annuel', JSON.stringify(plansMentioned('recap à 35')) === JSON.stringify([35]) && !annuelDemande('recap à 35'));

console.log('\n--- vérificateur ---');
check('35 € passe', verifierPrix('l\'offre à 35 € par mois').ok);
check('29 € passe', verifierPrix('29 € par mois avec engagement annuel').ok);
check('79 € bloqué', !verifierPrix('offre à 79 €').ok);

if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nUnitaires OK.');

if (!process.argv.includes('--live')) process.exit(0);

const { genererRecap } = require('../src/modules/snapss/redaction');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const analysis = {
  secteur: 'RESTAURANT', temperature: 'chaud',
  resume_factuel: 'Appel avec Magali du Café du Centre. Intéressée par la fidélité digitale pour ses habitués, veut le plan de base.',
};
const lead = { nom: 'Magali', entreprise: 'Café du Centre', secteur: 'RESTAURANT' };

(async () => {
  console.log('\n===== RECAP PAR DÉFAUT (doit dire 35 €, PAS 29 €) =====');
  const d = await genererRecap(analysis, lead, 'Arthur', {});
  if (!d) { console.error('génération KO'); process.exit(1); }
  console.log(d);
  check('défaut : contient 35 €', /35\s*€/.test(d));
  check('défaut : AUCUNE mention de 29 €', !/\b29\s*€/.test(d));
  check('défaut : AUCUNE mention d\'annuel/engagement', !/annuel|engagement/i.test(d));
  await sleep(25000);

  console.log('\n===== RECAP ANNUEL EXPLICITE (doit dire 29 €) =====');
  const a = await genererRecap(analysis, lead, 'Arthur', { annuel: true });
  if (!a) { console.error('génération KO'); process.exit(1); }
  console.log(a);
  check('annuel : contient 29 €', /\b29\s*€/.test(a));
  check('annuel : parle d\'engagement à l\'année', /annuel|ann[ée]e|engagement/i.test(a));
  check('annuel : prix vérifiés', verifierPrix(a).ok);

  if (ko) { console.error(`\n${ko} cas live KO`); process.exit(1); }
  console.log('\nLive OK.');
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
