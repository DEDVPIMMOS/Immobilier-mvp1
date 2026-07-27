/**
 * scripts/test-lien.js — Bouton/commande « Lien » : liens Snapss (2026-07-27).
 *
 * Offline (client WhatsApp mocké, aucun réseau) :
 *  A. Intégrité des données snapss-links (contraintes Meta : 10 lignes max, titres ≤ 24,
 *     descriptions ≤ 72, ids uniques préfixés lien_, URLs conformes au brief).
 *  B. Commande texte « lien »/« liens » → liste envoyée ; « c'est quoi le lien essai 7j »
 *     N'EST PAS capté (réservé à l'agent).
 *  C. list_reply → message contenant UNIQUEMENT l'URL (ou le code promo) brute.
 *  D. Repli texte si l'envoi de la liste échoue (API KO) — jamais bloqué.
 *  E. Prompt agent : les liens sont dans le system prompt (réponse texte libre possible).
 *
 * Lancer : node scripts/test-lien.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

setTimeout(() => { console.error('⏱️ TIMEOUT GLOBAL (2 min)'); process.exit(1); }, 2 * 60 * 1000);

function injectCache(relPath, exportsObj) {
  const p = require.resolve(relPath);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
}

// Client WhatsApp mocké (capture) — AVANT tout require.
const sent = { texts: [], lists: [] };
let listShouldFail = false;
injectCache('../src/modules/whatsapp/client', {
  sendTextMessage: async (to, text) => { sent.texts.push({ to, text: String(text) }); return { ok: true }; },
  sendQuickReplyButtons: async () => ({ ok: true }),
  sendListMessage: async (to, body, buttonText, sections) => {
    if (listShouldFail) throw new Error('mock: liste KO');
    sent.lists.push({ to, body, buttonText, sections });
    return { ok: true };
  },
  downloadMedia: async () => Buffer.from(''),
  sendTypingIndicator: async () => {},
  sendTemplate: async () => ({}),
});

const { LIENS_SECTIONS, LIEN_BY_ID, CODE_PROMO_1_MOIS } = require('../src/data/snapss-links');
const liens = require('../src/modules/snapss/liens');

const FROM = '33600000042';
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ` — ${extra}` : ''}`); }
}
const lastText = () => (sent.texts.length ? sent.texts[sent.texts.length - 1].text : '');
function reset() { sent.texts.length = 0; sent.lists.length = 0; listShouldFail = false; }

// Liens attendus (brief Arthur 2026-07-27) — verbatim.
const ATTENDUS = {
  lien_essai_7j: 'https://snapss.io/fr/lite?offre',
  lien_direct: 'https://snapss.io/fr/lite?direct',
  lien_35: 'https://buy.stripe.com/9B6fZi2kY1mm9SQ1Kqds41g',
  lien_7j_offerts: 'https://buy.stripe.com/aFa4gA3p28OO1mk1Kqds41e',
  lien_2sem_offertes: 'https://buy.stripe.com/dRm14o6Be4yy8OM60Gds41M',
  lien_59: 'https://buy.stripe.com/bJe14o2kY4yyaWUagWds402',
  lien_107: 'https://buy.stripe.com/aFa4gAcZC9SS8OM2Ouds404',
  lien_199: 'https://buy.stripe.com/4gM8wQcZC7KK5CA1Kqds40x',
  lien_599: 'https://buy.stripe.com/9B6dRaf7K9SSfda3Syds406',
  lien_promo_snapss100: 'SNAPSS100',
};

(async () => {
  console.log('=== TEST LIEN (bouton + commande + liste) ===');

  console.log('\n[A] intégrité des données snapss-links (contraintes Meta)');
  const rows = LIENS_SECTIONS.flatMap((s) => s.rows);
  check('10 lignes au total exactement (limite Meta = 10)', rows.length === 10, rows.length);
  check('3 sections', LIENS_SECTIONS.length === 3);
  check('titres de section ≤ 24 caractères', LIENS_SECTIONS.every((s) => s.title.length <= 24), JSON.stringify(LIENS_SECTIONS.map((s) => [s.title, s.title.length])));
  check('titres de ligne ≤ 24 caractères', rows.every((r) => r.title.length <= 24));
  check('descriptions ≤ 72 caractères', rows.every((r) => !r.description || r.description.length <= 72));
  check('ids uniques et préfixés lien_', new Set(rows.map((r) => r.id)).size === 10 && rows.every((r) => /^lien_/.test(r.id)));
  check('LIEN_BY_ID complet', Object.keys(LIEN_BY_ID).length === 10);
  check('les 10 valeurs sont EXACTEMENT celles du brief', rows.every((r) => ATTENDUS[r.id] === r.value), JSON.stringify(rows.map((r) => [r.id, r.value])));
  check('code promo 1 mois = SNAPSS100', CODE_PROMO_1_MOIS === 'SNAPSS100');

  console.log('\n[B] commande texte « lien »');
  reset();
  check('« lien » → consommé', await liens.handleLienText(FROM, 'lien') === true);
  check('liste envoyée (bouton « Choisir un lien »)', sent.lists.length === 1 && sent.lists[0].buttonText === 'Choisir un lien');
  check('liste = les 3 sections complètes', sent.lists[0].sections.flatMap((s) => s.rows).length === 10);
  reset();
  check('« Liens ! » → consommé (pluriel + ponctuation)', await liens.handleLienText(FROM, 'Liens !') === true);
  reset();
  check('« c\'est quoi le lien essai 7j » → PAS consommé (agent)', await liens.handleLienText(FROM, 'c\'est quoi le lien essai 7j') === false);
  check('« le lien » → PAS consommé', await liens.handleLienText(FROM, 'le lien') === false);

  console.log('\n[C] list_reply → UNIQUEMENT la valeur brute');
  for (const [id, attendu] of Object.entries(ATTENDUS)) {
    reset();
    const ok = await liens.handleLienListReply(FROM, id);
    check(`${id} → « ${attendu.slice(0, 44)}${attendu.length > 44 ? '…' : ''} » seul`, ok === true && sent.texts.length === 1 && lastText() === attendu, lastText());
  }
  reset();
  check('id inconnu lien_xxx → message d\'erreur propre', await liens.handleLienListReply(FROM, 'lien_xxx') === true && /inconnu/i.test(lastText()));
  check('id non-lien (autre liste) → non consommé', await liens.handleLienListReply(FROM, 'autre_id') === false);

  console.log('\n[D] repli texte si l\'envoi de liste échoue');
  reset();
  listShouldFail = true;
  await liens.sendLienList(FROM);
  check('repli texte envoyé avec les liens', sent.texts.length === 1 && lastText().includes(ATTENDUS.lien_essai_7j) && lastText().includes('SNAPSS100'), lastText().slice(0, 120));

  console.log('\n[E] liens dans le prompt système de l\'agent');
  const { buildAgentSystemPrompt } = require('../src/modules/snapss/agent-prompt');
  const prompt = buildAgentSystemPrompt('Testeur', 'DIGEST');
  check('bloc LIENS SNAPSS présent', /LIENS SNAPSS/.test(prompt));
  check('toutes les URLs du brief dans le prompt', Object.values(ATTENDUS).every((v) => prompt.includes(v)));

  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
