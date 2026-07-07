/**
 * scripts/test-recap-faouzi.js — Régénère le recap de Faouzi (CHICHA / DIAMOND LOUNGE 91)
 * après renforcement du system prompt (mécanisme flyer/QR, notif chicha, bénéfices, fin sèche).
 */

require('dotenv').config();
const { resolveLead, buildDraftReply } = require('../src/modules/snapss/redaction-command');

(async () => {
  const r = await resolveLead('Faouzi', 'DIAMOND LOUNGE 91');
  if (r.status === 'none') throw new Error('lead Faouzi / DIAMOND LOUNGE 91 introuvable');
  const prospect = r.matches[0];
  console.log(`Lead : ${prospect.nom_entreprise} (${prospect.nom_contact}) — secteur ${prospect.secteur || '—'}\n`);

  const { reply, draft } = await buildDraftReply('recap', prospect, {
    plans_forces: [35],
    instruction_additionnelle: '50 cartes offertes comme convenu pendant l\'appel',
  });
  console.log(reply);

  const corps = draft || '';
  const creuses = /je me réjouis|hâte de vous voir|au plaisir de|ravi de|n'hésitez pas/i.test(corps);
  console.log('\n--- Contrôles ---');
  console.log(`Flyer / QR / Wallet expliqué : ${/flyer|qr|wallet|scann/i.test(corps) ? 'oui ✓' : 'NON ✗'}`);
  console.log(`Cumul à chaque passage : ${/cumul|à chaque passage|chaque visite|repasse/i.test(corps) ? 'oui ✓' : 'à vérifier'}`);
  console.log(`Formule creuse présente : ${creuses ? 'OUI ✗' : 'non ✓'}`);
  console.log(`Tiret long : ${/—/.test(corps) ? 'OUI ✗' : 'non ✓'}`);
  process.exit(0);
})().catch((err) => { console.error(`ÉCHEC : ${err.message}`); process.exit(1); });
