/**
 * scripts/test-redaction-fauteuil.js — Rejoue la commande EXACTE de la capture WhatsApp
 * d'Arthur, de bout en bout (extraction 8b → résolution → génération 70b). Données réelles.
 */

require('dotenv').config();
const { extractIntent, resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

const COMMANDE = "Ok maintenant je veux un recap pour Léo MOUGENE de Le Fauteuil pour l'offre à 29€, 59€ et 107€. Parle lui aussi de l'app";

(async () => {
  console.log(`Commande : « ${COMMANDE} »\n`);

  const intent = await extractIntent(COMMANDE);
  console.log(`Extraction : ${JSON.stringify(intent)}`);
  if (JSON.stringify(intent.plans_forces) !== JSON.stringify([29, 59, 107])) {
    console.warn(`⚠ plans_forces attendu [29,59,107], obtenu ${JSON.stringify(intent.plans_forces)}`);
  }

  const r = await resolveLead(intent.nom, intent.entreprise);
  const detail = r.matches.map((p) => `${p.nom_entreprise} (${p.nom_contact || '—'})`).join(' | ');
  console.log(`Résolution : ${r.status}${detail ? ` — ${detail}` : ''}`);
  if (r.status === 'none') { console.log('→ Aucun lead. STOP.'); process.exit(1); }

  const { reply } = await buildDraftReply(intent.type, r.matches[0], {
    plans_forces: intent.plans_forces,
    instruction_additionnelle: intent.instruction_additionnelle,
  });
  console.log(`\n${reply}`);
  process.exit(0);
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
