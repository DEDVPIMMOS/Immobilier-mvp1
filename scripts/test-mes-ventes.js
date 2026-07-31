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
const round2c = (n) => Math.round(n * 100) / 100;
const lastText = () => (sent.length ? sent[sent.length - 1].text : '');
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

  // ---- A bis : agrégation équipe + dédup (fixtures synthétiques) ----
  console.log('\nA bis — agrégation équipe + dédup');
  const A_COM = [
    { createdAt: '2026-07-10T10:00:00.000Z', baseAmount: 59, rate: 1.6, amount: 94.4, status: 'PENDING', client: { entreprise: 'Perso A', leadId: 'L-PERSO' } },   // perso
    { createdAt: '2026-07-11T10:00:00.000Z', baseAmount: 200, rate: 0.25, amount: 50, status: 'PENDING', client: { entreprise: 'Shared Co', leadId: 'L-SHARED' } }, // override AUTORITAIRE (50 != 0.2*200=40)
    { createdAt: '2026-07-12T10:00:00.000Z', baseAmount: 300, rate: 0.2, amount: 60, status: 'PENDING', client: { entreprise: 'Solo Override', leadId: 'L-SOLO' } }, // override sans vente coéquipier connue
  ];
  const EQUIPE = [
    { closer: 'Bob', commissions: [
      { createdAt: '2026-07-11T10:00:00.000Z', baseAmount: 200, rate: 1.6, amount: 320, status: 'PENDING', client: { entreprise: 'Shared Co', leadId: 'L-SHARED' } }, // MÊME vente que l'override d'Arthur → dédup
      { createdAt: '2026-07-13T10:00:00.000Z', baseAmount: 35, rate: 1.6, amount: 56, status: 'PENDING', client: { entreprise: 'Bob Direct', leadId: 'L-BOB' } },     // direct → 0.2*35 = 7
    ] },
    { closer: 'Zoe', commissions: [
      { createdAt: '2026-07-14T10:00:00.000Z', baseAmount: 107, rate: 1.6, amount: 171.2, status: 'PENDING', client: { entreprise: 'Zoe Deal', leadId: 'L-ZOE' } },   // direct → 0.2*107 = 21.4
    ] },
  ];
  const rt = buildVentesReport(A_COM, { depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true, equipe: EQUIPE });
  check('A23 perso intact (Perso A seul)', rt.ventes_perso.length === 1 && rt.ventes_perso[0].entreprise === 'Perso A');
  check('A24 dédup : Shared Co UNE seule fois', rt.ventes_equipe.filter((v) => v.entreprise === 'Shared Co').length === 1, JSON.stringify(rt.ventes_equipe.map((v) => v.entreprise)));
  const shared = rt.ventes_equipe.find((v) => v.entreprise === 'Shared Co');
  check('A25 dédup : montant AUTORITAIRE de l\'override (50), pas 320 ni 40', shared.commission === 50, JSON.stringify(shared));
  check('A26 dédup : override enrichi du nom du closer (Bob)', shared.closer === 'Bob', JSON.stringify(shared));
  const solo = rt.ventes_equipe.find((v) => v.entreprise === 'Solo Override');
  check('A27 override sans coéquipier connu : closer null, montant 60', solo.commission === 60 && solo.closer === null);
  const bob = rt.ventes_equipe.find((v) => v.entreprise === 'Bob Direct');
  check('A28 vente directe coéquipier : commission = 0,2 x MRR (7), closer Bob', bob.commission === 7 && bob.closer === 'Bob');
  const zoe = rt.ventes_equipe.find((v) => v.entreprise === 'Zoe Deal');
  check('A29 vente directe coéquipier : 0,2 x 107 = 21.4, closer Zoe', zoe.commission === 21.4 && zoe.closer === 'Zoe');
  check('A30 total_equipe = 50 + 60 + 7 + 21.4 = 138.4', rt.total_equipe.commission_totale === 138.4, rt.total_equipe.commission_totale);
  check('A31 total_general = perso 94.4 + équipe 138.4 = 232.8', rt.total_general.commission_totale === 232.8, rt.total_general.commission_totale);
  check('A32 équipe = 4 lignes (2 overrides + 2 directes dédupées)', rt.ventes_equipe.length === 4, rt.ventes_equipe.length);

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

  // Équipe LIVE : agrège les clés de Clément + Mathieu (table closers réelle, _testClosers pas encore posé).
  const juilletEq = await mesVentesData({ depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true }, CLOSER);
  if (juilletEq.erreur) {
    check('B6 avec équipe : API joignable', false, juilletEq.erreur);
  } else {
    check('B6 équipe : ventes_equipe présente', Array.isArray(juilletEq.ventes_equipe) && juilletEq.ventes_equipe.length >= 1);
    check('B7 équipe : coéquipiers agrégés (Clément + Mathieu)', (juilletEq.equipe_closers || []).includes('Clément') && (juilletEq.equipe_closers || []).includes('Mathieu'), JSON.stringify(juilletEq.equipe_closers));
    const nommes = (juilletEq.ventes_equipe || []).filter((v) => v.closer);
    check('B8 équipe : ventes directes attribuées à un closer nommé', nommes.length >= 1);
    check('B9 équipe : commission coéquipier = 0,2 x MRR', nommes.every((v) => v.mrr === null || v.commission === Math.round(v.mrr * 0.2 * 100) / 100), JSON.stringify(nommes.slice(0, 3)));
    const mathieu = (juilletEq.ventes_equipe || []).filter((v) => v.closer === 'Mathieu');
    check('B10 Mathieu : vente 107 → commission 21.4', mathieu.some((v) => v.mrr === 107 && v.commission === 21.4), JSON.stringify(mathieu));
    const clement = (juilletEq.ventes_equipe || []).filter((v) => v.closer === 'Clément');
    check('B11 Clément : ventes 35 → commission 7', clement.some((v) => v.mrr === 35 && v.commission === 7), JSON.stringify(clement));
    check('B12 override Arthur conservé (closer null, montant autoritaire)', (juilletEq.ventes_equipe || []).some((v) => v.closer === null && typeof v.commission === 'number'));
    check('B13 total_equipe = somme des lignes équipe', juilletEq.total_equipe.commission_totale === Math.round((juilletEq.ventes_equipe || []).reduce((s, v) => s + (v.commission || 0), 0) * 100) / 100);
    check('B14 total_general = perso + équipe', juilletEq.total_general.commission_totale === Math.round((juilletEq.total_perso.commission_totale + juilletEq.total_equipe.commission_totale) * 100) / 100);
    check('B15 équipe n\'altère pas le perso', !juillet.erreur && juilletEq.total_perso.commission_totale === juillet.total_perso.commission_totale, `eq=${juilletEq.total_perso.commission_totale} solo=${juillet.total_perso && juillet.total_perso.commission_totale}`);
    check('B16 total avec équipe > total sans équipe', !juillet.erreur && juilletEq.total_general.commission_totale > juillet.total_general.commission_totale);
    console.log(`     → équipe: ${(juilletEq.ventes_equipe || []).length} lignes (${nommes.length} nommées), closers=${(juilletEq.equipe_closers || []).join('/')}, total_general ${juilletEq.total_general.commission_totale} €`);
  }

  const futur = await mesVentesData({ depuis: '2030-01-01' }, CLOSER);
  check('B17 période future : message « aucune vente », pas de crash', !futur.erreur && /Aucune vente/i.test(futur.message || ''), JSON.stringify(futur).slice(0, 120));

  // ============================================================ D. formatFacture + mes_ventes TERMINAL
  console.log('\nD — formatFacture (pur) + mes_ventes terminal');
  const { formatFacture, toFacture, sumTotaux, applyCorrections } = tools;
  const { getSession, clearSession } = require('../src/modules/whatsapp/session-store');

  const factSynth = toFacture({
    titre: 'juillet 2026', depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true,
    ventes_perso: [
      { entreprise: 'Le régal vire', date: '2026-07-30', mrr: 35, commission: 56, taux: 1.6, statut_paiement: 'en attente' },
      { entreprise: 'FLUFFY DREAM', date: '2026-07-27', mrr: 107, commission: 171.2, taux: 1.6, statut_paiement: 'en attente' },
    ],
    ventes_equipe: [
      { entreprise: 'Vittoria', date: '2026-07-27', mrr: 35, commission: 7, taux: 0.2, statut_paiement: 'en attente', closer: 'Clément' },
      { entreprise: 'Top auto', date: '2026-07-08', mrr: 255, commission: 51, taux: 0.2, statut_paiement: 'en attente', closer: null },
    ],
  });
  const msgD = formatFacture(factSynth);
  check('D1 en-tête « 📊 Facture juillet 2026 »', /^📊 Facture juillet 2026$/m.test(msgD), msgD.split('\n')[0]);
  check('D2 ventes directes + ligne numérotée formatée', /\*Ventes directes :\*/.test(msgD) && msgD.includes('1. Le régal vire - 30/07 - 35€ - 56€'), msgD);
  check('D3 sous-total perso calculé JS (2 ventes, 142€ MRR, 227.2€)', msgD.includes('Sous-total : 2 ventes, 142€ MRR, 227.2€ de commission'), msgD);
  check('D4 section équipe avec (closer) nommé', /\*Ventes équipe :\*/.test(msgD) && msgD.includes('Vittoria - 27/07 - 35€ - 7€ (Clément)'), msgD);
  check('D5 ligne équipe sans closer → (closer ?)', msgD.includes('Top auto - 08/07 - 255€ - 51€ (closer ?)'), msgD);
  check('D6 total général JS (4 ventes, 285.2€)', msgD.includes('*Total général : 4 ventes, 285.2€ de commission*'), msgD);
  const tpD = sumTotaux(factSynth.ventes_perso), teD = sumTotaux(factSynth.ventes_equipe);
  check('D7 totaux = sumTotaux (JS, pas LLM)', tpD.commission_totale === 227.2 && teD.commission_totale === 58 && round2c(tpD.commission_totale + teD.commission_totale) === 285.2);

  await clearSession(FROM);
  sent.length = 0;
  const outD = await tools.executeTool('mes_ventes', { depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true }, { from: FROM, closer: CLOSER });
  check('D8 mes_ventes terminal (terminal:true, rien au LLM)', outD && outD.terminal === true && outD.toLLM == null, JSON.stringify(outD));
  check('D9 message facture envoyé par le code', /^📊 Facture juillet 2026/m.test(lastText()), lastText().slice(0, 80));
  const sessD = await getSession(FROM);
  check('D10 facture stockée en session', !!(sessD.derniere_facture && Array.isArray(sessD.derniere_facture.ventes_perso) && sessD.derniere_facture.ventes_perso.length >= 1));
  check('D11 message envoyé == formatFacture(session) (déterministe)', lastText() === formatFacture(sessD.derniere_facture));

  // ============================================================ E. corrections (applyCorrections + tool)
  console.log('\nE — corrections');
  const factBase = toFacture({
    titre: 'juillet 2026', depuis: '2026-07-01', jusqua: '2026-07-31', inclure_equipe: true,
    ventes_perso: [
      { entreprise: 'FLUFFY DREAM', date: '2026-07-27', mrr: 107, commission: 171.2, taux: 1.6, statut_paiement: 'en attente' },
      { entreprise: 'OXYGENE BY ALEXIS', date: '2026-07-27', mrr: 35, commission: 56, taux: 1.6, statut_paiement: 'en attente' },
    ],
    ventes_equipe: [
      { entreprise: 'Top auto', date: '2026-07-08', mrr: 255, commission: 51, taux: 0.2, closer: null, statut_paiement: 'en attente' },
      { entreprise: 'Top auto', date: '2026-07-08', mrr: 348, commission: 73.95, taux: 0.21, closer: null, statut_paiement: 'en attente' },
    ],
  });

  const e2 = applyCorrections(factBase, [{ action: 'ajouter', entreprise: 'Frites et Frangin', mrr: 59, taux: 1.6, section: 'perso' }]).facture;
  const frites = e2.ventes_perso.find((v) => /frites/i.test(v.entreprise));
  check('E2 ajout Frites et Frangin : ligne 59€ → commission 94.4', !!(frites && frites.mrr === 59 && frites.commission === 94.4), JSON.stringify(frites));
  check('E2 total perso recalculé (171.2+56+94.4=321.6)', sumTotaux(e2.ventes_perso).commission_totale === 321.6, sumTotaux(e2.ventes_perso).commission_totale);

  const e3 = applyCorrections(factBase, [{ action: 'modifier', entreprise: 'Fluffy Dream', taux: 1.8 }]).facture;
  const fluffy = e3.ventes_perso.find((v) => /fluffy/i.test(v.entreprise));
  check('E3 « Fluffy Dream x1.8 » : commission 192.6, MRR inchangé', fluffy.mrr === 107 && fluffy.commission === 192.6, JSON.stringify(fluffy));

  const e4 = applyCorrections(factBase, [{ action: 'modifier', entreprise: 'Oxygène', mrr: 59 }]).facture;
  const oxy = e4.ventes_perso.find((v) => /oxyg/i.test(v.entreprise));
  check('E4 « Oxygène c\'est 59 pas 35 » : MRR 59, commission 94.4 (taux mémorisé)', oxy.mrr === 59 && oxy.commission === 94.4, JSON.stringify(oxy));

  const e5 = applyCorrections(factBase, [{ action: 'supprimer', entreprise: 'Top auto' }]).facture;
  check('E5 « enlève Top auto » : les 2 lignes disparaissent', e5.ventes_equipe.filter((v) => /top auto/i.test(v.entreprise)).length === 0, JSON.stringify(e5.ventes_equipe));

  const e6 = applyCorrections(factBase, [
    { action: 'ajouter', entreprise: 'Frites et Frangin', mrr: 59, taux: 1.6 },
    { action: 'modifier', entreprise: 'Oxygène', mrr: 59 },
    { action: 'supprimer', entreprise: 'Top auto' },
  ]).facture;
  check('E6 multi-corrections (ajout+modif+suppr) toutes appliquées',
    e6.ventes_perso.some((v) => /frites/i.test(v.entreprise)) && e6.ventes_perso.find((v) => /oxyg/i.test(v.entreprise)).commission === 94.4 && e6.ventes_equipe.length === 0,
    JSON.stringify(e6.ventes_perso.map((v) => v.entreprise)) + ' | equipe=' + e6.ventes_equipe.length);

  const e7 = applyCorrections(factBase, [{ action: 'modifier', entreprise: 'Inexistant SARL', mrr: 100 }]);
  check('E7 ligne introuvable : warning + facture inchangée', e7.warnings.length === 1 && /aucune ligne/i.test(e7.warnings[0]) && e7.facture.ventes_perso.length === factBase.ventes_perso.length, JSON.stringify(e7.warnings));

  const msgE = formatFacture(e6);
  const totalComE = round2c(sumTotaux(e6.ventes_perso).commission_totale + sumTotaux(e6.ventes_equipe).commission_totale);
  const totalVentesE = e6.ventes_perso.length + e6.ventes_equipe.length;
  check('E8 total du message = calcul JS (jamais le LLM)', msgE.includes(`*Total général : ${totalVentesE} vente${totalVentesE > 1 ? 's' : ''}, ${totalComE}€ de commission*`), msgE);

  // correction_facture via executeTool
  await clearSession(FROM);
  sent.length = 0;
  const outNoFact = await tools.executeTool('correction_facture', { corrections: [{ action: 'ajouter', entreprise: 'X', mrr: 35 }] }, { from: FROM, closer: CLOSER });
  check('E9 correction sans facture → « Pas de facture » terminal', outNoFact.terminal === true && /Pas de facture/i.test(lastText()), lastText().slice(0, 80));

  await tools.executeTool('mes_ventes', { depuis: '2026-07-01', jusqua: '2026-07-31' }, { from: FROM, closer: CLOSER });
  sent.length = 0;
  const outCorr = await tools.executeTool('correction_facture', { corrections: [{ action: 'ajouter', entreprise: 'Frites et Frangin', mrr: 59, taux: 1.6, section: 'perso' }] }, { from: FROM, closer: CLOSER });
  check('E10 correction_facture terminal : facture renvoyée avec la ligne ajoutée', outCorr.terminal === true && /Frites et Frangin/.test(lastText()) && /📊 Facture/.test(lastText()), lastText().slice(0, 120));
  const sessE = await getSession(FROM);
  check('E11 facture session mise à jour (ligne persistée)', sessE.derniere_facture.ventes_perso.some((v) => /frites/i.test(v.entreprise)));

  // ============================================================ C. agent bout-en-bout (LLM)
  console.log('\nC — agent (LLM réel, WhatsApp mocké)');
  const closersMod = require('../src/modules/snapss/closers');
  closersMod._setClosersForTest(new Map([[FROM, { snapss_api_key: process.env.SNAPSS_CRM_API_KEY, nom: 'TestVentes', actif: true }]]));

  // spy executeTool pour capter le tool-call
  const toolCalls = [];
  const origExec = tools.executeTool;
  tools.executeTool = async (name, args, ctx) => { toolCalls.push({ name, args }); return origExec(name, args, ctx); };

  const agent = require('../src/modules/snapss/agent');
  const reset = () => { sent.length = 0; toolCalls.length = 0; };

  await clearSession(FROM);

  console.log('C1 — « liste mes ventes de juillet » (facture terminale)');
  reset();
  await agent.handleAgentText(FROM, 'liste mes ventes de juillet');
  const c1 = toolCalls.find((t) => t.name === 'mes_ventes');
  check('C1 outil mes_ventes appelé', !!c1, JSON.stringify(toolCalls.map((t) => t.name)));
  check('C1 depuis = début juillet 2026', c1 && String(c1.args.depuis || '').startsWith('2026-07'), c1 && JSON.stringify(c1.args));
  check('C1 facture formatée par le code envoyée', /📊 Facture/.test(lastText()) && lastText().length > 20, lastText().slice(0, 160));

  console.log('C1b — « ajoute Frites et Frangin, 59 euros, commission fois 1.6 à ma facture »');
  reset();
  await agent.handleAgentText(FROM, 'ajoute Frites et Frangin, 59 euros, commission fois 1.6 à ma facture');
  const c1b = toolCalls.find((t) => t.name === 'correction_facture');
  check('C1b outil correction_facture appelé', !!c1b, JSON.stringify(toolCalls.map((t) => t.name)));
  check('C1b facture recalculée renvoyée avec Frites et Frangin', /Frites et Frangin/i.test(lastText()) && /📊 Facture/.test(lastText()), lastText().slice(0, 160));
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
