/**
 * scripts/test-recap-leo.js — Recap multi-plans (35/59/107) pour Léo (Le Fauteuil).
 * Doit présenter une MONTÉE EN GAMME lisible (volume de cartes qui grimpe, campagnes),
 * pas un dump de specs, un seul levier promo.
 */

require('dotenv').config();
const { resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

(async () => {
  const r = await resolveLead('Léo', 'Le Fauteuil');
  if (r.status === 'none') throw new Error('lead Léo / Le Fauteuil introuvable');
  const prospect = r.matches[0];
  console.log(`Lead : ${prospect.nom_entreprise} (${prospect.nom_contact}) — secteur ${prospect.secteur || 'null'}\n`);

  const { reply, draft } = await buildDraftReply('recap', prospect, {
    plans_forces: [35, 59, 107],
    instruction_additionnelle: 'pour le lancer je lui offre des cartes en plus le premier mois',
  });
  console.log(reply);

  const corps = draft || '';
  console.log('\n--- Contrôles ---');
  console.log(`Volume cartes qui grimpe (115 et 235) : ${/115/.test(corps) && /235/.test(corps) ? 'oui ✓' : 'à vérifier'}`);
  console.log(`Campagnes citées : ${/campagne/i.test(corps) ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Notifs NON détaillées (pas 500/2000/5000) : ${/(500|2000|2 ?000|5000|5 ?000)/.test(corps) ? 'NON ✗ (détaille les notifs)' : 'oui ✓'}`);
  console.log(`Setup 300 mentionné : ${/300/.test(corps) ? 'oui' : 'non'}`);
  console.log(`Tiret long : ${/—/.test(corps) ? 'OUI ✗' : 'non ✓'}`);
  process.exit(0);
})().catch((err) => { console.error(`ÉCHEC : ${err.message}`); process.exit(1); });
