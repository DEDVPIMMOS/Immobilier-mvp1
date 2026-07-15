/**
 * test-rdv-greeting.js — Briefing RDV sur salutation (F1c).
 *   node scripts/test-rdv-greeting.js            → tests purs (regex + formatage)
 *   node scripts/test-rdv-greeting.js --real      → + lecture réelle (sync closer + RDV du jour)
 * Aucune écriture CRM Snapss. Le mode --real fait une sync (upsert du miroir prospects, comme l'usage normal).
 */
require('dotenv').config();
const assert = require('assert');
const { isGreeting, formatGreetingBrief, GREETING_RE } = require('../src/modules/snapss/rdv-greeting');

let ok = 0;
const check = (cond, label) => { assert.ok(cond, label); console.log('  ✓', label); ok++; };

const NO_LONG_DASH = /[—–]/; // tirets longs interdits dans les messages WhatsApp

(async () => {
  console.log('1) Détection de salutation');
  for (const g of ['bonjour immos', 'bonjour', 'Salut Immos', 'coucou !', 'hello immo', 'bjr', 'slt immos', 'BONSOIR', 'hey', 'good morning']) {
    check(isGreeting(g), `salutation reconnue: "${g}"`);
  }
  for (const n of ['bonjour, fais-moi un recap', 'brief', 'go 25', 'fiche yellow pizza', 'nouveaux ?', '', 'bonjour je voudrais un point', 'recap léo']) {
    check(!isGreeting(n), `NON-salutation ignorée: "${n}"`);
  }

  console.log('\n2) Formatage du briefing (aucun tiret long)');
  const sample = [
    { heure: '9h', nom_entreprise: 'Barbercheap', nom_contact: 'André' },
    { heure: '14h30', nom_entreprise: 'Le comptoir des trois filles', nom_contact: 'doris' },
    { heure: '18h', nom_entreprise: 'Adom Mécanique', nom_contact: 'Adom Mécanique' }, // contact == entreprise → entreprise seule
  ];
  const msg = formatGreetingBrief(sample, 'Arthur');
  console.log('  --- message ---\n' + msg.split('\n').map((l) => '    ' + l).join('\n'));
  check(msg.includes('Bonjour Arthur !'), 'signature closer présente');
  check(msg.includes('Tes RDV du jour (3)'), 'compteur RDV correct');
  check(msg.indexOf('9h') < msg.indexOf('14h30') && msg.indexOf('14h30') < msg.indexOf('18h'), 'ordre chronologique respecté');
  check(msg.includes('André (Barbercheap)'), 'nom (entreprise) formaté');
  check(!NO_LONG_DASH.test(msg), 'aucun tiret long dans le briefing');

  const vide = formatGreetingBrief([], 'Arthur');
  check(vide.includes('Aucun RDV'), 'cas 0 RDV géré');
  check(!NO_LONG_DASH.test(vide), 'aucun tiret long (cas vide)');
  check(GREETING_RE instanceof RegExp, 'GREETING_RE exporté');

  if (process.argv.includes('--real')) {
    console.log('\n3) Lecture réelle (closer + RDV du jour)');
    const { listActiveClosers } = require('../src/modules/snapss/closers');
    const { runSyncSafe, fetchProspectRows } = require('../src/modules/snapss/briefing');
    const { rdvsFromRows } = require('../src/modules/snapss/rdv-cron');
    const closers = await listActiveClosers();
    console.log('  closers actifs:', closers.map((c) => `${c.nom || '?'}(${c.numero})`).join(', '));
    for (const closer of closers) {
      const snap = await runSyncSafe(closer);
      const rows = await fetchProspectRows('id, snapss_id, nom_entreprise, nom_contact, statut, rdv_datetime');
      const rdvs = rdvsFromRows(rows, snap, new Date());
      console.log(`\n  === ${closer.nom || closer.numero} (${rdvs.length} RDV aujourd'hui) ===`);
      console.log(formatGreetingBrief(rdvs, closer.nom).split('\n').map((l) => '    ' + l).join('\n'));
    }
  }

  console.log(`\n✅ ${ok} assertions OK`);
  process.exit(0); // session-store enregistre un setInterval au chargement → forcer la sortie
})().catch((e) => { console.error('\n❌ ÉCHEC:', e.message); process.exit(1); });
