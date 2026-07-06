/**
 * scripts/test-redaction.js — Génère les 2 brouillons de test du module snapss/redaction.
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

  console.log('OK : 2 brouillons générés, aucun tiret long.');
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
