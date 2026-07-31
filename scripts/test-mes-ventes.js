/**
 * scripts/test-mes-ventes.js — Tests de l'outil agent `mes_ventes` (facture / commissions).
 *
 * A) buildVentesReport (PUR, fixtures synthétiques) : split perso/équipe, filtre période (jour de
 *    Paris), montant à vérifier, repli base*rate, totaux/arrondis, période vide.
 * B) mesVentesData (LIVE, GET /commissions en lecture seule sous la clé env) : forme réelle,
 *    montants numériques, inclure_equipe, garde-fous (depuis invalide, période sans vente).
 * C) Agent bout-en-bout (LLM réel, WhatsApp mocké) : « mes ventes de juillet », « facture … équipe ».
 *
 * RÉEL : Groq, API Snapss (lecture). MOCKÉ : envoi WhatsApp. WRITE_MODE=off (aucune écriture).
 * Lancer : node scripts/test-mes-ventes.js   (exit 0 = OK, 1 = échec)
 */

'use strict';
require('dotenv').config();
process.env.IMMOS_AGENT = 'on';
process.env.SNAPSS_CRM_WRITE_MODE = 'off';

setTimeout(() => { console.error('⏱️ TIMEOUT GLOBAL (5 min)'); process.exit(1); }, 5 * 60 * 1000);

const FROM = '33600000097';

// --- mock WhatsApp AVANT tout require (aucun message ne part) ---
const clientPath = require.resolve('../src/modules/whatsapp/client.js');
const sent = [];
const waMock = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'sendTextMessage') return async (to, text) => { sent.push({ kind: 'text', to, text: String(text) }); return { ok: true }; };
    if (prop === 'sendQuickReplyButtons') return async (to, body, buttons) => { sent.push({ kind: 'buttons', to, text: String(body), buttons }); return { ok: true }; };
    return async () => ({});
  },
});
require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: waMock };

const tools = require('../src/modules/snapss/agent-tools');
const { buildVentesReport, mesVentesData } = tools;

// harnais
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ` — ${extra}` : ''}`); }
}

(async () => {
  console.log('=== TEST mes_ventes ===\n');

  // ============================================================ A. buildVentesReport (pur)
  console.log('A — buildVentesReport (fixtures synthétiques)');
  const FIX = [
    { createdAt: '2026-07-15T10:00:00.000Z', baseAmount: 35, rate: 1.6, amount: 56, status: 'PENDING', client: { entreprise: 'Resto A' } },
    { createdAt: '2026-07-20T10:00:00.000Z', baseAmount: 59, rate: 1.36, amount: 80.24, status: 'PAID', client: { entreprise: 'Resto B' } },
    { createdAt: '2026-07-08T10:00:00.000Z', baseAmount: 255, rate: 0.2, amount: 51, status: 'PENDING', client: { entreprise: 'Team X' } },
    { createdAt: '2026-06-30T23:30:00.000Z', baseAmount: 35, rate: 1.6, amount: 56, status: 'PAID', client: { entreprise: 'Frontiere juin vers juillet' } }, // jour Paris = 2026-07-01 → DEDANS
    { createdAt: '2026-07-31T23:30:00.000Z', baseAmount: 35, rate: 1.6, amount: 56, status: 'PENDING', client: { entreprise: 'Frontiere juillet vers aout' } }, // jour Paris = 2026-08-01 → DEHORS
    { createdAt: '2026-05-10T10:00:00.000Z', baseAmount: 35, rate: 1.6, amount: 56, status: 'PAID', client: { entreprise: 'Vieux mai' } },
    { createdAt: '2026-07-25T10:00:00.000Z', baseAmount: null, rate: null, amount: null, status: 'PENDING', client: { entreprise: 'Sans montant' } }, // rate absent → perso, montant à vérifier
    { createdAt: '2026-07-26T10:00:00.000Z', baseAmount: 107, rate: 1.6, amount: null, status: 'PENDING', client: { entreprise: 'Amount manquant' } }, // repli base*rate = 171.2
  ];
  const r = buildVentesReport(FIX, { depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: false });

  check('A1 perso = 5 lignes (rate>=1 + rate absent, hors mai/aout)', r.ventes_perso.length === 5, r.ventes_perso.map((v) => v.entreprise).join(', '));
  check('A2 frontière juin→juillet DEDANS (jour de Paris)', r.ventes_perso.some((v) => /Frontiere juin/.test(v.entreprise)));
  check('A3 frontière juillet→août DEHORS', !r.ventes_perso.some((v) => /Frontiere juillet/.test(v.entreprise)));
  check('A4 vieux mai exclu', !r.ventes_perso.some((v) => v.entreprise === 'Vieux mai'));
  check('A5 commission lue depuis amount (Resto A = 56)', r.ventes_perso.find((v) => v.entreprise === 'Resto A').commission === 56);
  check('A6 taux réduit respecté (Resto B = 80.24, pas 59*1.6)', r.ventes_perso.find((v) => v.entreprise === 'Resto B').commission === 80.24);
  const sansMontant = r.ventes_perso.find((v) => v.entreprise === 'Sans montant');
  check('A7 « montant à vérifier » : commission null + note', sansMontant.commission === null && /vérifier/.test(sansMontant.note || ''), JSON.stringify(sansMontant));
  check('A8 repli base*rate quand amount manque (Amount manquant = 171.2)', r.ventes_perso.find((v) => v.entreprise === 'Amount manquant').commission === 171.2);
  check('A9 total_perso.commission_totale = 363.44 (arrondi, pas de dérive flottante)', r.total_perso.commission_totale === 363.44, r.total_perso.commission_totale);
  check('A10 total_perso.a_verifier = 1', r.total_perso.a_verifier === 1, JSON.stringify(r.total_perso));
  check('A11 sans inclure_equipe : pas de ventes_equipe', r.ventes_equipe === undefined);
  check('A12 total_general = total_perso quand pas d\'équipe', r.total_general.commission_totale === 363.44, r.total_general.commission_totale);
  check('A13 periode formatée « 01/07 - 31/07 »', r.periode === '01/07 - 31/07', r.periode);
  check('A14 source citée (GET /commissions)', /commissions/i.test(r.source));

  const re = buildVentesReport(FIX, { depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true });
  check('A15 inclure_equipe : 1 ligne équipe (Team X, rate<1)', re.ventes_equipe.length === 1 && re.ventes_equipe[0].entreprise === 'Team X');
  check('A16 ligne équipe : closer = null', re.ventes_equipe[0].closer === null);
  check('A17 avertissement équipe (closer non exposé)', /closer/i.test(re.avertissement_equipe || ''));
  check('A18 total_equipe.commission_totale = 51', re.total_equipe.commission_totale === 51, re.total_equipe.commission_totale);
  check('A19 total_general = perso + équipe = 414.44', re.total_general.commission_totale === 414.44, re.total_general.commission_totale);

  const vide = buildVentesReport(FIX, { depuis: '2030-01-01', jusqua: '2030-12-31', inclure_equipe: true });
  check('A20 période sans vente : message propre', typeof vide.message === 'string' && /Aucune vente/i.test(vide.message), vide.message);
  check('A21 période vide : totaux à 0, pas de crash', vide.total_perso.nombre === 0 && vide.total_general.commission_totale === 0);
  check('A22 commissions [] : pas de crash', buildVentesReport([], { depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: false }).ventes_perso.length === 0);

  // ============================================================ B. mesVentesData (live)
  console.log('\nB — mesVentesData (API Snapss réelle, lecture seule)');
  const CLOSER = { numero: FROM, apiKey: process.env.SNAPSS_CRM_API_KEY, nom: 'TestVentes' };

  const bad = await mesVentesData({ depuis: '' }, CLOSER);
  check('B1 depuis invalide → erreur (aucun appel)', typeof bad.erreur === 'string', JSON.stringify(bad));

  const juillet = await mesVentesData({ depuis: '2026-07-01', jusqua: '2026-07-31' }, CLOSER);
  if (juillet.erreur) {
    check('B2 juillet : API joignable', false, juillet.erreur);
  } else {
    check('B2 juillet : ventes_perso non vide', Array.isArray(juillet.ventes_perso) && juillet.ventes_perso.length >= 1, `n=${juillet.ventes_perso.length}`);
    const tousNum = juillet.ventes_perso.every((v) => (v.mrr === null || typeof v.mrr === 'number') && (v.commission === null || typeof v.commission === 'number'));
    check('B3 juillet : montants numériques (ou null explicite), jamais inventés', tousNum);
    check('B4 juillet : total cohérent avec la somme des lignes', juillet.total_perso.commission_totale === Math.round(juillet.ventes_perso.reduce((s, v) => s + (v.commission || 0), 0) * 100) / 100);
    check('B5 juillet : source /commissions citée', /commissions/i.test(juillet.source));
    console.log(`     → ${juillet.ventes_perso.length} ventes perso, commission totale ${juillet.total_perso.commission_totale} €`);
  }

  const juilletEq = await mesVentesData({ depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true }, CLOSER);
  if (!juilletEq.erreur) {
    check('B6 avec équipe : clé ventes_equipe présente', Array.isArray(juilletEq.ventes_equipe));
    check('B7 avec équipe : avertissement closer non attribué', /closer/i.test(juilletEq.avertissement_equipe || ''));
    check('B8 avec équipe : lignes équipe sans closer nommé', (juilletEq.ventes_equipe || []).every((v) => v.closer === null));
    console.log(`     → ${(juilletEq.ventes_equipe || []).length} commissions indirectes (équipe), total_general ${juilletEq.total_general.commission_totale} €`);
  } else { check('B6 avec équipe : API joignable', false, juilletEq.erreur); }

  const futur = await mesVentesData({ depuis: '2030-01-01' }, CLOSER);
  check('B9 période future : message « aucune vente », pas de crash', !futur.erreur && /Aucune vente/i.test(futur.message || ''), JSON.stringify(futur).slice(0, 120));

  // ============================================================ C. agent bout-en-bout (LLM)
  console.log('\nC — agent (LLM réel, WhatsApp mocké)');
  const closersMod = require('../src/modules/snapss/closers');
  closersMod._setClosersForTest(new Map([[FROM, { snapss_api_key: process.env.SNAPSS_CRM_API_KEY, nom: 'TestVentes', actif: true }]]));

  // spy executeTool pour capter le tool-call
  const toolCalls = [];
  const origExec = tools.executeTool;
  tools.executeTool = async (name, args, ctx) => { toolCalls.push({ name, args }); return origExec(name, args, ctx); };

  const agent = require('../src/modules/snapss/agent');
  const { clearSession } = require('../src/modules/whatsapp/session-store');
  const lastText = () => (sent.length ? sent[sent.length - 1].text : '');
  const reset = () => { sent.length = 0; toolCalls.length = 0; };

  await clearSession(FROM);

  console.log('C1 — « liste mes ventes de juillet »');
  reset();
  await agent.handleAgentText(FROM, 'liste mes ventes de juillet');
  const c1 = toolCalls.find((t) => t.name === 'mes_ventes');
  check('C1 outil mes_ventes appelé', !!c1, JSON.stringify(toolCalls.map((t) => t.name)));
  check('C1 depuis = début juillet 2026', c1 && String(c1.args.depuis || '').startsWith('2026-07'), c1 && JSON.stringify(c1.args));
  check('C1 réponse chiffrée envoyée au closer', /\d/.test(lastText()) && lastText().length > 10, lastText().slice(0, 160));
  await clearSession(FROM);

  console.log('\nC2 — « ma facture depuis le 1er juillet avec l\'équipe »');
  reset();
  await agent.handleAgentText(FROM, 'ma facture depuis le 1er juillet avec l\'équipe');
  const c2 = toolCalls.find((t) => t.name === 'mes_ventes');
  check('C2 outil mes_ventes appelé', !!c2, JSON.stringify(toolCalls.map((t) => t.name)));
  check('C2 inclure_equipe = true', c2 && (c2.args.inclure_equipe === true || c2.args.inclure_equipe === 'true'), c2 && JSON.stringify(c2.args));
  check('C2 réponse envoyée', lastText().length > 10, lastText().slice(0, 160));
  await clearSession(FROM);

  console.log(`\n=== BILAN : ✅ ${pass} · ❌ ${fail} ===`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CRASH TEST:', e); process.exit(1); });
