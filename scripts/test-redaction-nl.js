/**
 * scripts/test-redaction-nl.js — Teste la commande en langage naturel de bout en bout
 * (extraction Groq 8b → résolution lead → génération 70b) sur les DONNÉES RÉELLES.
 * N'envoie RIEN sur WhatsApp. Usage : node scripts/test-redaction-nl.js
 */

require('dotenv').config();
const { extractIntent, resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const PAUSE_70B_MS = 65000; // fenêtre tokens/minute Groq entre deux générations 70b

async function runCommand(titre, commande, { genererSiPropose = true } = {}) {
  console.log(`\n========== ${titre} ==========`);
  console.log(`Commande : « ${commande} »`);

  const intent = await extractIntent(commande);
  console.log(`Extraction : ${JSON.stringify(intent)}`);
  if (!intent.nom || !intent.entreprise) {
    console.log('→ Lead non identifié (nom ou entreprise manquant), rien généré.');
    return null;
  }

  const r = await resolveLead(intent.nom, intent.entreprise);
  const detail = r.matches.map((p) => `${p.nom_entreprise} (${p.nom_contact || '—'})`).join(' | ');
  console.log(`Résolution : ${r.status}${detail ? ` — ${detail}` : ''}`);

  if (r.status === 'none') {
    console.log('→ Aucun lead : rien généré (comportement attendu).');
    return null;
  }
  if (r.status === 'multiple') {
    console.log('→ Ambigu : en prod, liste numérotée envoyée, pas de génération.');
    return null;
  }
  if (r.status === 'propose' && !genererSiPropose) return null;
  if (r.status === 'propose') console.log('(en prod : confirmation « oui/non » demandée AVANT cette génération)');

  const options = { plans_forces: intent.plans_forces, instruction_additionnelle: intent.instruction_additionnelle };
  const { reply } = await buildDraftReply(intent.type, r.matches[0], options);
  console.log(`\n${reply}`);
  return reply;
}

(async () => {
  // 1. Plan forcé, sans instruction additionnelle
  const r1 = await runCommand('TEST 1 — plan forcé', "recap de l'offre à 29 pour magali cafe du centre");
  if (r1 && !/29\s*€|29 euros/.test(r1)) console.warn('⚠ TEST 1 : le brouillon ne mentionne pas 29 €');

  await pause(PAUSE_70B_MS);

  // 2. Instruction additionnelle — la commande exacte demandée ("Cameron du garage")
  await runCommand('TEST 2 — commande exacte demandée', 'recap pour Cameron du garage, ajoute que je peux lui offrir 50 cartes en plus comme évoqué dans l\'appel');

  // 2bis. Même commande sur un lead qui existe vraiment (Charly, seul contact "garage" en base)
  const r2 = await runCommand('TEST 2bis — instruction additionnelle sur lead réel', 'recap pour Charly du garage, ajoute que je peux lui offrir 50 cartes en plus comme évoqué dans l\'appel');
  if (r2 && !/50\s*cartes/i.test(r2)) console.warn('⚠ TEST 2bis : les 50 cartes n\'apparaissent pas dans le brouillon');

  await pause(PAUSE_70B_MS);

  // 3. Cas simple nom + entreprise — doit marcher comme avant
  const r3 = await runCommand('TEST 3 — cas simple', 'recap Pauline The House of Hair');
  if (r3 && !r3.includes('📝')) console.warn('⚠ TEST 3 : réponse inattendue');

  console.log('\nOK : les 3 commandes ont été traitées.');
  process.exit(0);
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
