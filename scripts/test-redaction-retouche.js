/**
 * scripts/test-redaction-retouche.js — Vérifie (1) le matching tolérant sur le lead
 * "CHICHA / DIAMOND LOUNGE 91" avec faute + nom partiel, et (2) la boucle de retouche
 * (régénération avec « tutoie », « plus court », « termine par … »). Données réelles.
 */

require('dotenv').config();
const { resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function checkResolve(label, nom, entreprise, attendu) {
  const r = await resolveLead(nom, entreprise);
  const detail = r.matches.map((p) => `${p.nom_entreprise} (${p.nom_contact || '—'})`).join(' | ');
  const ok = r.status !== 'none';
  console.log(`[${label}] « ${nom} / ${entreprise} » → ${r.status}${detail ? ` — ${detail}` : ''} ${ok ? '✓' : '✗'}`);
  if (attendu && !detail.includes(attendu)) console.warn(`  ⚠ attendu contient « ${attendu} »`);
  return r;
}

(async () => {
  // 1. Matching tolérant : faute (DIAMON) + nom partiel, doit retrouver le bon lead
  await checkResolve('TYPO partiel  ', 'Faouzi', 'DIAMON LOUNGE 91', 'DIAMOND LOUNGE 91');
  await checkResolve('TYPO complet  ', 'Faouzi', 'CHICHA DIAMON LOUNGE 91', 'DIAMOND LOUNGE 91');
  const rOk = await checkResolve('EXACT partiel ', 'Faouzi', 'DIAMOND LOUNGE 91', 'DIAMOND LOUNGE 91');
  if (rOk.status === 'none') throw new Error('le lead DIAMOND LOUNGE 91 doit être trouvé');

  const prospect = rOk.matches[0];

  // 2. Boucle de retouche : brouillon initial, puis remarques cumulées → régénération
  console.log('\n--- Brouillon initial (recap, plan 29) ---');
  const base = await buildDraftReply('recap', prospect, { plans_forces: [29] });
  console.log(base.reply);
  if (!base.ok) throw new Error('brouillon initial échoué');

  await pause(65000);

  console.log('\n--- Après retouches : tutoie + plus court + "On se rebip jeudi" ---');
  const retouche = await buildDraftReply('recap', prospect, {
    plans_forces: [29],
    retouches: ['tutoie le prospect, on se connaît bien', 'fais plus court et plus simple', 'termine par « On se rebip jeudi »'],
  });
  console.log(retouche.reply);

  const corps = retouche.draft || '';
  const tutoie = /\btu\b|\bt'|\bton\b|\btes\b|\btoi\b/i.test(corps) && !/\bvous\b|\bvotre\b/i.test(corps);
  console.log(`\nTutoiement appliqué : ${tutoie ? 'oui ✓' : 'NON ✗'}`);
  console.log(`« On se rebip jeudi » présent : ${/rebip/i.test(corps) ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Aucun tiret long : ${/—/.test(corps) ? 'NON ✗' : 'oui ✓'}`);

  console.log('\nOK : matching tolérant + boucle de retouche testés.');
  process.exit(0);
})().catch((err) => {
  console.error(`ÉCHEC : ${err.message}`);
  process.exit(1);
});
