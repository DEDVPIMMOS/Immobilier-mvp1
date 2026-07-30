/**
 * scripts/test-redaction.js — Génère les brouillons de test du module snapss/redaction.
 * Usage : node scripts/test-redaction.js
 */

require('dotenv').config();
const { genererCodePromo, genererRecap, choisirLevierPromo } = require('../src/modules/snapss/redaction');

// Fixture 1 : prospect tiède, offre lite → code_promo, levier attendu = semaine_offerte, signé Arthur
const analyseTiede = {
  lead_evoque: 'Cameron de QC Barber',
  societe: 'QC Barber',
  secteur: 'WELLNESS',
  freins_detectes: ['paper_card'],
  temperature: 'tiede',
  taille_besoin: 'petit',
  offre_suggeree: 'lite',
  statut_detecte: 'A_CLOSER',
  next_action: 'envoyer le lien d\'activation de l\'essai',
  next_action_date: null,
  message_a_rediger: 'code_promo',
  resume_factuel: 'Cameron est intéressé mais hésite encore, il trouve sa carte papier dépassée. Arthur doit lui envoyer le lien d\'essai.',
};
const leadCameron = { nom: 'Cameron', entreprise: 'QC Barber', secteur: 'WELLNESS' };

// Fixture 2 : post-démo chaud, offre app → recap, signé Léa (preuve que la signature est dynamique)
const analyseChaude = {
  lead_evoque: 'Julie de Chez Marcel',
  societe: 'Chez Marcel',
  secteur: 'RESTAURANT',
  freins_detectes: ['no_return'],
  temperature: 'chaud',
  taille_besoin: 'gros',
  offre_suggeree: 'app_complete',
  statut_detecte: 'DEMO_FAITE',
  next_action: 'rappel pour finaliser',
  next_action_date: '2026-07-07T14:00:00+02:00',
  message_a_rediger: 'recap',
  resume_factuel: 'Démo faite ce matin, Julie a beaucoup aimé les notifications géolocalisées. Rappel demain 14h pour finaliser.',
};
const leadJulie = { nom: 'Julie', entreprise: 'Chez Marcel', secteur: 'RESTAURANT' };

// Fixture 3 : programme existant PAPIER (carte à tampons) → doit reconnaître l'existant sans le dénigrer
const analysePapier = {
  lead_evoque: 'Sami de Salon Sami',
  societe: 'Salon Sami',
  secteur: 'WELLNESS',
  freins_detectes: ['paper_card'],
  temperature: 'chaud',
  taille_besoin: 'petit',
  offre_suggeree: 'lite',
  statut_detecte: 'DEMO_FAITE',
  next_action: 'envoyer le récap',
  next_action_date: null,
  message_a_rediger: 'recap',
  programme_existant: 'papier',
  declic: null,
  note_fondateurs: 'Sami a une carte à tampons depuis des années, les clients la perdent souvent. Démo bien reçue, veut le récap.',
  resume_factuel: 'Sami a une carte à tampons depuis des années, les clients la perdent souvent. Il a bien aimé la démo, veut le récap.',
};
const leadSami = { nom: 'Sami', entreprise: 'Salon Sami', secteur: 'WELLNESS' };

// Fixture 4 : programme existant CAISSE (Zelty) + DECLIC → le déclic doit primer sur le modèle
const analyseCaisse = {
  lead_evoque: 'Nadia du Bistrot Nadia',
  societe: 'Bistrot Nadia',
  secteur: 'RESTAURANT',
  freins_detectes: ['no_communication'],
  temperature: 'chaud',
  taille_besoin: 'gros',
  offre_suggeree: 'app_complete',
  statut_detecte: 'A_CLOSER',
  next_action: 'envoyer le récap avant la fin de semaine',
  next_action_date: null,
  message_a_rediger: 'recap',
  programme_existant: 'caisse',
  declic: 'les notifications push pour relancer les clients qui ne reviennent pas',
  note_fondateurs: 'Nadia gère déjà la fidélité via sa caisse Zelty mais trouve que ça ne relance personne. Convaincue par les notifications push.',
  resume_factuel: 'Nadia gère déjà la fidélité via sa caisse Zelty mais trouve que ça ne relance personne. Ce qui l\'a convaincue : pouvoir prévenir ses clients directement sur leur téléphone.',
};
const leadNadia = { nom: 'Nadia', entreprise: 'Bistrot Nadia', secteur: 'RESTAURANT' };

// Fixture 5 : programme existant NON DÉTERMINÉ → ne doit RIEN affirmer sur l'existant
const analyseNonDetermine = {
  lead_evoque: 'Karim de Karim Motors',
  societe: 'Karim Motors',
  secteur: 'AUTRE',
  freins_detectes: [],
  temperature: 'tiede',
  taille_besoin: 'petit',
  offre_suggeree: 'lite',
  statut_detecte: 'RDV_PRIS',
  next_action: 'rappel demain pour finaliser',
  next_action_date: null,
  message_a_rediger: 'recap',
  programme_existant: 'non_determine',
  declic: null,
  resume_factuel: 'Karim est intéressé par l\'offre de base, veut réfléchir jusqu\'à demain.',
};
const leadKarim = { nom: 'Karim', entreprise: 'Karim Motors', secteur: 'AUTRE' };

// Fixture 6 : instructionAdditionnelle "sans app" DÈS LA COMMANDE INITIALE (pas une retouche) →
// l'app ne doit apparaître nulle part, même avec un palier à 107 € (>= seuil 59 €) qui la
// déclencherait par défaut (fix 2 : appSuppressed doit lire instructionAdditionnelle en plus des retouches)
const analyseSansApp = {
  lead_evoque: 'Farid de Farid Auto',
  societe: 'Farid Auto',
  secteur: 'AUTRE',
  freins_detectes: [],
  temperature: 'chaud',
  taille_besoin: 'gros',
  offre_suggeree: 'app_complete',
  statut_detecte: 'A_CLOSER',
  next_action: 'envoyer le récap',
  next_action_date: null,
  message_a_rediger: 'recap',
  programme_existant: 'non_determine',
  declic: null,
  resume_factuel: 'Farid est chaud, veut le récap avec l\'offre à 107 euros.',
};
const leadFarid = { nom: 'Farid', entreprise: 'Farid Auto', secteur: 'AUTRE' };
const TERMES_APP_RE = /\bapp(?:li|lication)?\b|g[ée]olocal|campagnes?\s+marketing|menu in-?app/i;

function verifier(nom, texte, signatureAttendue) {
  if (!texte) throw new Error(`${nom} : brouillon null (échec Groq ?)`);
  if (/—/.test(texte)) throw new Error(`${nom} : contient un tiret long malgré le filet de sécurité`);
  const derniereLigne = texte.trim().split('\n').pop().trim();
  if (derniereLigne !== signatureAttendue) {
    console.warn(`⚠ ${nom} : dernière ligne "${derniereLigne}" ≠ signature attendue "${signatureAttendue}"`);
  }
  console.log(`\n===== ${nom} =====\n${texte}\n`);
}

(async () => {
  console.log(`Levier tiède attendu : ${JSON.stringify(choisirLevierPromo(analyseTiede))}`);

  const brouillonPromo = await genererCodePromo(analyseTiede, leadCameron, 'Arthur');
  verifier('CODE_PROMO (tiède, lite, Arthur)', brouillonPromo, 'Arthur');

  // max_tokens 8000 compte dans le quota tokens/minute Groq : 2 appels dos à dos → 429.
  // En prod les brouillons partent un par un (un par vocal), la pause n'existe qu'ici.
  console.log('(pause 65 s pour la fenêtre de rate limit Groq…)');
  await new Promise((r) => setTimeout(r, 65000));

  const brouillonRecap = await genererRecap(analyseChaude, leadJulie, 'Léa');
  verifier('RECAP (chaud, app, Léa)', brouillonRecap, 'Léa');

  console.log('(pause 65 s pour la fenêtre de rate limit Groq…)');
  await new Promise((r) => setTimeout(r, 65000));

  const brouillonPapier = await genererRecap(analysePapier, leadSami, 'Arthur');
  verifier('RECAP (programme_existant=papier, Arthur)', brouillonPapier, 'Arthur');

  console.log('(pause 65 s pour la fenêtre de rate limit Groq…)');
  await new Promise((r) => setTimeout(r, 65000));

  const brouillonCaisse = await genererRecap(analyseCaisse, leadNadia, 'Arthur');
  verifier('RECAP (programme_existant=caisse, declic, Arthur)', brouillonCaisse, 'Arthur');

  console.log('(pause 65 s pour la fenêtre de rate limit Groq…)');
  await new Promise((r) => setTimeout(r, 65000));

  const brouillonNonDetermine = await genererRecap(analyseNonDetermine, leadKarim, 'Arthur');
  verifier('RECAP (programme_existant=non_determine, Arthur)', brouillonNonDetermine, 'Arthur');

  console.log('(pause 65 s pour la fenêtre de rate limit Groq…)');
  await new Promise((r) => setTimeout(r, 65000));

  const brouillonSansApp = await genererRecap(analyseSansApp, leadFarid, 'Arthur', { planForce: 107, instructionAdditionnelle: 'sans app' });
  verifier('RECAP (instructionAdditionnelle="sans app", palier 107, Arthur)', brouillonSansApp, 'Arthur');
  if (TERMES_APP_RE.test(brouillonSansApp)) {
    throw new Error('FIX 2 KO : mention de l\'app ou d\'une feature app malgré instructionAdditionnelle="sans app"');
  }
  console.log('Fix 2 OK : aucune mention de l\'app ni de ses features malgré le palier 107 € (>= seuil 59 €) et instructionAdditionnelle="sans app".');

  console.log('OK : 6 brouillons générés, aucun tiret long.');
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
