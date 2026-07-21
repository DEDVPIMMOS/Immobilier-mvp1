/**
 * scripts/test-boulangerie.js — Détection boulangerie par nom (2026-07-21).
 *
 * Pattern validé sur les données réelles : 670 leads live + 1000 lignes prospects,
 * 38 matchs live, 0 faux positif applicable (les matchs à metier strict — ex. un resto
 * "…Pain-Salades" — ne sont JAMAIS reclassés, le metier gagne).
 * Contrat : détection = AFFICHAGE + FILTRE uniquement. AUCUNE fenêtre d'appel
 * (boulangerie reste "journée" — choix conscient, à revoir avec Arthur s'il veut une fenêtre).
 *
 * 100 % local. Usage : node scripts/test-boulangerie.js
 */

'use strict';

const { boulangerieRe, detecterMetierParNom, metierAffiche, creneauxPourLead } = require('../src/data/snapss-catalog');
const { matchLead, FILTRES } = require('../src/modules/snapss/sprint-filtre');
const { trierFile } = require('../src/modules/snapss/trieur');

setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 30000).unref();

let n = 0;
let ko = 0;
function check(label, cond) {
  n++;
  if (!cond) { ko++; console.error(`  ✗ ${label}`); }
  else console.log(`  ✓ ${label}`);
}

console.log('1. Regex — noms réels de la base (doivent matcher)');
for (const nom of [
  'Boulangerie Levain et tradition', 'M.S BOULANGERIE', 'La Boulange de Castel',
  'Le fournil du boulanger', 'Fournil de camélia', 'Au Pain D\'Antan',
  'Une bouchée de Pains', 'L’arbre à pain', 'L\'Authentique Pâtissier Boulanger',
]) check(nom, boulangerieRe.test(nom));

console.log('2. Regex — non-boulangeries (ne doivent PAS matcher)');
for (const nom of [
  'Les Copains d\'abord',      // "pains" collé dans un mot → \b protège
  'Le Petit Café', 'Garage Dupont', 'Barber Shop 91', 'PAINT & DECO', // paint ≠ pain
]) check(nom, !boulangerieRe.test(nom));

console.log('3. detecterMetierParNom — le metier strict gagne toujours');
check('resto "…Pain-Salades" → null (jamais reclassé)',
  detecterMetierParNom({ metier: 'restaurant', nom_entreprise: 'Chez L\'andalou Pizzas-Paella-Frites-Plats Préparés-Pain-Salades' }) === null);
check('retail "Boulangerie Des 4 Routes" → null',
  detecterMetierParNom({ metier: 'retail', nom_entreprise: 'Boulangerie Des 4 Routes' }) === null);
check('autre "Boulangerie morin" → boulangerie',
  detecterMetierParNom({ metier: 'autre', nom_entreprise: 'Boulangerie morin' }) === 'boulangerie');
check('null "Le Vieux Fournil" → boulangerie',
  detecterMetierParNom({ metier: null, nom_entreprise: 'Le Vieux Fournil' }) === 'boulangerie');
check('coach jamais reclassé', detecterMetierParNom({ metier: 'coach', nom_entreprise: 'Boulangerie X' }) === null);
check('précédence garage sur boulangerie (nom ambigu)',
  detecterMetierParNom({ metier: 'autre', nom_entreprise: 'Garage du Fournil' }) === 'garage');
check('autre sans mot-clé → null', detecterMetierParNom({ metier: 'autre', nom_entreprise: 'Studio Zen' }) === null);

console.log('4. metierAffiche — libellé enrichi, jamais le metier remplacé');
check('"autre (boulangerie)"', metierAffiche({ metier: 'autre', nom_entreprise: 'Boulangerie morin' }) === 'autre (boulangerie)');
check('"autre (garage)"', metierAffiche({ metier: 'autre', nom_entreprise: 'Garage Dupont' }) === 'autre (garage)');
check('metier null détecté → "(boulangerie)"', metierAffiche({ metier: null, nom_entreprise: 'Au Pain D\'Antan' }) === '(boulangerie)');
check('metier strict inchangé', metierAffiche({ metier: 'restaurant', nom_entreprise: 'Boulangerie Saey Tertre' }) === 'restaurant');
check('autre non détecté inchangé', metierAffiche({ metier: 'autre', nom_entreprise: 'Studio Zen' }) === 'autre');

console.log('5. FENÊTRE INCHANGÉE — boulangerie détectée reste "journée" (choix conscient)');
check('creneauxPourLead(autre + Boulangerie) === null (JOURNEE)',
  creneauxPourLead({ metier: 'autre', nom_entreprise: 'Boulangerie morin' }) === null);
check('garage garde sa fenêtre 18h-20h (non régressé)',
  Array.isArray(creneauxPourLead({ metier: 'autre', nom_entreprise: 'Garage Dupont' })));

console.log('6. Filtre de sprint « go boulangerie »');
const F = FILTRES['boulangerie'];
check('filtre défini (+ alias boulanger/boulangeries)', !!F && !!FILTRES['boulangeries'] && !!FILTRES['boulanger']);
check('matche autre + nom boulangerie', matchLead({ statut: 'NRP_2', metier: 'autre', nom_entreprise: 'Boulangerie morin' }, F));
check('ne matche pas un resto au nom boulanger', !matchLead({ statut: 'NRP_2', metier: 'restaurant', nom_entreprise: 'Boulangerie Saey Tertre' }, F));
check('ne matche pas un garage au nom ambigu', !matchLead({ statut: 'NRP_2', metier: 'autre', nom_entreprise: 'Garage du Fournil' }, F));
check('ne matche pas un autre quelconque', !matchLead({ statut: 'NRP_2', metier: 'autre', nom_entreprise: 'Studio Zen' }, F));

console.log('7. Trieur — une boulangerie détectée n\'est PAS boostée (pas de fenêtre)');
{
  const boul = { id: 'b1', statut: 'NRP_1', metier: 'autre', nom_entreprise: 'Boulangerie morin', created_at: '2026-06-01T10:00:00Z', rdv_datetime: null, date_relance: null, dernier_appel_at: null };
  const autre = { id: 'a1', statut: 'NRP_1', metier: 'autre', nom_entreprise: 'Studio Zen', created_at: '2026-01-01T10:00:00Z', rdv_datetime: null, date_relance: null, dernier_appel_at: null };
  const file = trierFile([boul, autre], new Date('2026-07-22T10:30:00+02:00')); // 10h30 : fenêtre boulangerie inerte
  check('ordre historique (created_at) conservé', file[0].id === 'a1' && file[1].id === 'b1');
}

console.log(`\n${n - ko}/${n} OK${ko ? ` — ${ko} ÉCHEC(S)` : ''}`);
process.exit(ko ? 1 : 0);
