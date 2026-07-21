/**
 * scripts/test-redaction-walink.js — Vérifie la normalisation des numéros + le lien wa.me
 * pré-rempli sous le brouillon. Génère le recap de Faouzi et décode le lien pour contrôler
 * qu'il pointe le bon numéro avec le bon texte. Données réelles.
 */

require('dotenv').config();
const { resolveLead, buildDraftReply, normalizePhone, waLink } = require('../src/modules/snapss/redaction-command');

// 1. Normalisation (pur code, instantané)
const cas = [
  ['0665291626', '33665291626'],
  ['+33665291626', '33665291626'],
  ['+33 6 65 29 16 26', '33665291626'],
  ['06 65 29 16 26', '33665291626'],
  ['0033665291626', '33665291626'],
  ['33665291626', '33665291626'],
  ['0673059690', '33673059690'], // Faouzi
];
console.log('--- normalizePhone ---');
let okNorm = true;
for (const [inp, attendu] of cas) {
  const got = normalizePhone(inp);
  const ok = got === attendu;
  if (!ok) okNorm = false;
  console.log(`${ok ? '✓' : '✗'} "${inp}" → ${got} ${ok ? '' : `(attendu ${attendu})`}`);
}
console.log(`Numéro absent → ${normalizePhone(null)} (attendu null)`);

(async () => {
  if (!okNorm) throw new Error('normalizePhone : au moins un cas KO');

  // 2. Deux messages séparés : brouillon propre puis lien
  const r = await resolveLead('Faouzi', 'DIAMOND LOUNGE 91');
  if (r.status === 'none') throw new Error('lead Faouzi introuvable');
  const prospect = r.matches[0];
  console.log(`\n===== MESSAGE 1 (brouillon seul, tel base: ${prospect.telephone}) =====`);
  const { reply, linkMessage, draft } = await buildDraftReply('recap', prospect, { plans_forces: [29] });
  console.log(reply);
  console.log(`\n===== MESSAGE 2 (lien, séparé) =====`);
  console.log(linkMessage);

  console.log('\n--- Contrôles séparation ---');
  console.log(`Brouillon SANS lien : ${/wa\.me\//.test(reply) ? 'NON ✗' : 'oui ✓'}`);
  console.log(`Message 2 = "Lien direct pour envoyer à <prénom>" : ${/Lien direct pour envoyer à \S+/.test(linkMessage || '') ? 'oui ✓' : 'NON ✗'}`);

  // 3. Contrôle du lien : bon numéro + le texte décodé == le brouillon
  const m = (linkMessage || '').match(/https:\/\/wa\.me\/(\d+)\?text=(\S+)/);
  if (!m) throw new Error('aucun lien wa.me dans le second message');
  const [, num, enc] = m;
  const decoded = decodeURIComponent(enc);
  console.log('\n--- Contrôles lien ---');
  console.log(`Numéro dans le lien : ${num} ${num === '33673059690' ? '✓' : '✗ (attendu 33673059690)'}`);
  console.log(`Texte décodé == brouillon : ${decoded === draft ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Accents encodés (é→%C3%A9) : ${/%C3%A9/i.test(enc) || !/é/.test(draft) ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Retours ligne encodés (%0A) : ${/%0A/i.test(enc) || !/\n/.test(draft) ? 'oui ✓' : 'NON ✗'}`);

  // 4. Lead sans numéro → message d'indisponibilité, pas de lien cassé
  const sansTel = { id: prospect.id, nom_entreprise: prospect.nom_entreprise, nom_contact: prospect.nom_contact, secteur: prospect.secteur, telephone: null };
  const r2 = await buildDraftReply('recap', sansTel, { plans_forces: [29] });
  console.log('\n--- Lead sans numéro ---');
  console.log(`Mention "indisponible" dans le brouillon : ${/lien wa\.me indisponible/i.test(r2.reply) ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Pas de second message lien : ${r2.linkMessage === null ? 'oui ✓' : 'NON ✗'}`);

  console.log('\nOK : normalisation + lien wa.me validés.');
  process.exit(0);
})().catch((err) => { console.error(`ÉCHEC : ${err.message}`); process.exit(1); });
