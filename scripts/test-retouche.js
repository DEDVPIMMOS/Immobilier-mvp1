/**
 * scripts/test-retouche.js — Passe de RÉÉCRITURE des retouches (snapss/retouche.js).
 *
 * 1. Unitaires (sans réseau) : vérificateur de prix, montants €, tirets longs.
 * 2. --live : Groq réel — génère un recap baseline (template inchangée) puis enchaîne les
 *    retouches en PASSE DE RÉÉCRITURE, textes complets avant/après :
 *      a. "Vouvoie, pas de tu"            → attendu : 0 occurrence de la famille "tu"
 *      b. "plus court"                    → attendu : strictement plus court
 *      c. "parle pas de l'app"            → attendu : aucune mention app/géoloc/campagnes/300 €
 *      d. "présente les deux offres, 59 et 107" (sur la baseline)
 *      e. "explique-lui juste le fonctionnement par écrit, pas un recap" (sur la baseline)
 *    Appels espacés 25 s (clé Groq tier gratuit).
 */

'use strict';

require('dotenv').config();
const { reecrireBrouillon, verifierPrix, montantsEuros } = require('../src/modules/snapss/retouche');

let ko = 0;
const check = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${detail ? ` (${detail})` : ''}`); };

console.log('--- vérificateur de prix (unitaires) ---');
// Les DEUX prix de chaque palier coexistent (corrigé Arthur 2026-07-21) :
// mensuel sans engagement 35/59/107/599 (défaut) ET annuel 29/49/89/499 (sur demande).
check('paliers mensuels acceptés (35/59/107/599)', verifierPrix('35 €, 59 € par mois, 107 euros ou 599€').ok);
check('prix annuels acceptés (29/49/89/499)', verifierPrix('en annuel : 29 €, 49 €, 89 € ou 499 €').ok);
check('setup 300 accepté', verifierPrix('setup 300 €').ok);
check('cartes/notifs suppl. acceptées', verifierPrix('carte à 0,55€ ou 0,75€, notifs de 50€ à 390€').ok);
check('prix inventé bloqué', !verifierPrix('une offre à 79 € par mois').ok, JSON.stringify(verifierPrix('une offre à 79 € par mois').horsCatalogue));
check('montants extraits', JSON.stringify(montantsEuros('59 € puis 300€ et 2000 notifications')) === JSON.stringify([59, 300]));
check('texte sans € ok', verifierPrix('115 cartes et 2000 notifications').ok);
if (ko) { console.error(`${ko} unitaires KO`); process.exit(1); }
console.log('Unitaires OK.');

if (!process.argv.includes('--live')) process.exit(0);

const { genererRecap } = require('../src/modules/snapss/redaction');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Compte APRES retrait des accents : en JS, \b voit "û" comme une frontière ("coûte" matcherait
// \bte\b). On retire aussi les exemples entre guillemets (une notification citée s'adresse au
// CLIENT FINAL du commerce, pas au prospect : son tutoiement est legitime).
const deQuote = (t) => String(t).replace(/["«»“”][^"«»“”]{0,120}["«»“”]/g, ' ');
const foldT = (t) => deQuote(t).normalize('NFD').replace(/[̀-ͯ]/g, '');
const tuCount = (t) => (foldT(t).match(/\b(tu|t'|te|tes|ton|ta|toi)\b/gi) || []).length;
const vousCount = (t) => (foldT(t).match(/\b(vous|votre|vos)\b/gi) || []).length;
const appMention = (t) => /\b(app|appli|application|g[ée]oloc\w*|campagnes?)\b/i.test(t);

const analysis = {
  secteur: 'RESTAURANT',
  temperature: 'chaud',
  resume_factuel: "Appel avec Léo du restaurant Le Fauteuil. Intéressé par la fidélité digitale, paye déjà des campagnes SMS. Veut voir l'offre à 59.",
  plan_mentionne: 59,
};
const lead = { nom: 'Léo', entreprise: 'Le Fauteuil', secteur: 'RESTAURANT' };

(async () => {
  console.log('\n===== BASELINE (template actuelle, inchangée) =====');
  const base = await genererRecap(analysis, lead, 'Arthur', {});
  if (!base) { console.error('baseline KO'); process.exit(1); }
  console.log(base);
  console.log(`>>> tu=${tuCount(base)} vous=${vousCount(base)} · ${base.length} car.`);
  await sleep(25000);

  // a. vouvoie — enchaîné sur la baseline
  console.log('\n===== a. RÉÉCRITURE "Vouvoie, pas de tu" =====');
  const a = await reecrireBrouillon(base, 'Vouvoie, pas de tu', 'Arthur');
  if (!a.ok) { console.error('KO:', a.raison); process.exit(1); }
  console.log(a.texte);
  check('a. zéro tutoiement', tuCount(a.texte) === 0, `tu=${tuCount(a.texte)} vous=${vousCount(a.texte)}`);
  check('a. prix intacts', verifierPrix(a.texte).ok);
  await sleep(25000);

  // b. plus court — enchaîné sur le texte VOUVOYÉ (retouches successives sur le dernier texte)
  console.log('\n===== b. RÉÉCRITURE "plus court" (sur le texte vouvoyé) =====');
  const b = await reecrireBrouillon(a.texte, 'plus court', 'Arthur');
  if (!b.ok) { console.error('KO:', b.raison); process.exit(1); }
  console.log(b.texte);
  check('b. vraiment plus court', b.texte.length < a.texte.length, `${a.texte.length} → ${b.texte.length} car.`);
  check('b. vouvoiement conservé (non demandé de changer)', tuCount(b.texte) === 0, `tu=${tuCount(b.texte)}`);
  await sleep(25000);

  // c. enlever l'app — sur la baseline (qui contient l'option app)
  console.log('\n===== c. RÉÉCRITURE "parle pas de l\'app" (sur la baseline) =====');
  const c = await reecrireBrouillon(base, "parle pas de l'app", 'Arthur');
  if (!c.ok) { console.error('KO:', c.raison); process.exit(1); }
  console.log(c.texte);
  check('c. aucune mention app/géoloc/campagnes', !appMention(c.texte));
  await sleep(25000);

  // d. présenter deux offres
  console.log('\n===== d. RÉÉCRITURE "présente les deux offres, celle à 59 et celle à 107" =====');
  const d = await reecrireBrouillon(base, 'présente les deux offres, celle à 59 € et celle à 107 € (235 cartes, 5000 notifications), du moins cher au plus cher', 'Arthur');
  if (!d.ok) { console.error('KO:', d.raison); process.exit(1); }
  console.log(d.texte);
  check('d. les deux prix présents', /59\s*€/.test(d.texte) && /107\s*€/.test(d.texte));
  check('d. prix catalogue uniquement', verifierPrix(d.texte).ok);
  await sleep(25000);

  // e. sortir de la structure recap
  console.log('\n===== e. RÉÉCRITURE "explique-lui juste le fonctionnement par écrit, pas un recap" =====');
  const e = await reecrireBrouillon(base, "explique-lui juste comment ça fonctionne, simplement, pas un recap d'offre, pas de prix", 'Arthur');
  if (!e.ok) { console.error('KO:', e.raison); process.exit(1); }
  console.log(e.texte);
  check('e. prix retirés comme demandé', montantsEuros(e.texte).length === 0, JSON.stringify(montantsEuros(e.texte)));

  console.log('\n--- signature ---');
  for (const [n, t] of [['a', a.texte], ['b', b.texte], ['c', c.texte], ['d', d.texte], ['e', e.texte]]) {
    const last = t.split(/\n/).filter((l) => l.trim()).pop().trim();
    check(`${n}. signature Arthur en dernière ligne`, last === 'Arthur', last);
  }
  if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
  console.log('\nTous les cas live passent.');
  process.exit(0);
})().catch((e2) => { console.error('FATAL', e2); process.exit(1); });
