/**
 * scripts/test-tunnel-stop.js — Commande « stop » : arrêt propre d'un sprint en cours.
 *
 * Vérifie : décompte de confirmation (traités / passés / restants), tunnel + états temporaires
 * vidés (tunnel_traites, tunnel_passes), garde « appelé aujourd'hui » (dernier_appel_at en base)
 * PAS touchée (un lead traité aujourd'hui ne ressort pas au « go » suivant, un « passé »
 * redevient proposable), « stop » sans sprint, et non-interférence avec l'état
 * attente_vocal_repondu (où « stop » annule seulement l'attente du vocal).
 * Mocks : fetch, Supabase, client WhatsApp, pipeline (même harnais que test-tunnel-noshow).
 *
 * Lancer : node scripts/test-tunnel-stop.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'off';

const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;
// Métier "autre" (journée, pas de fenêtre) → jamais exclu par l'heure du test.
const L1 = { id: 'l1', snapss_id: 'snap1', nom_entreprise: 'Alpha', statut: 'NRP_1', metier: 'autre', created_at: '2026-07-01T00:00:00Z' };
const L2 = { id: 'l2', snapss_id: 'snap2', nom_entreprise: 'Bravo', statut: 'NOUVEAU', metier: 'autre', created_at: '2026-07-02T00:00:00Z' };
const L3 = { id: 'l3', snapss_id: 'snap3', nom_entreprise: 'Charlie', statut: 'NOUVEAU', metier: 'autre', created_at: '2026-07-03T00:00:00Z' };

global.fetch = async (url, opts = {}) => {
  const u = new URL(url); const path = u.pathname.replace(/^.*\/api/, '');
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: { frustrations: ['paper_card'] }, notes: [], deal: null });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) return ok({ ok: true });
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'nf' };
};

function makeSupabase() {
  const tables = { prospects: [], sessions_whatsapp: [] };
  function from(table) {
    if (!tables[table]) tables[table] = [];
    const rows = tables[table];
    const st = { filters: [], upsert: null, onConflict: null, update: null, single: false, limitN: null };
    const exec = () => {
      if (st.upsert) { for (const nr of st.upsert) { const i = rows.findIndex((x) => x[st.onConflict] === nr[st.onConflict]); if (i >= 0) rows[i] = { ...rows[i], ...nr }; else rows.push({ ...nr }); } return Promise.resolve({ data: null, error: null }); }
      let out = rows.filter((r) => st.filters.every(([c, v]) => r[c] === v));
      if (st.update) { out.forEach((r) => Object.assign(r, st.update)); return Promise.resolve({ data: out, error: null }); }
      if (st.single) return Promise.resolve({ data: out[0] || null, error: null });
      if (st.limitN != null) out = out.slice(0, st.limitN);
      return Promise.resolve({ data: out, error: null });
    };
    const api = { select() { return api; }, in() { return api; }, not() { return api; }, gte() { return api; }, order() { return api; }, range() { return api; },
      eq(c, v) { st.filters.push([c, v]); return api; }, limit(n) { st.limitN = n; return api; },
      maybeSingle() { st.single = true; return exec(); },
      upsert(r, o) { st.upsert = Array.isArray(r) ? r : [r]; st.onConflict = o && o.onConflict; return exec(); },
      update(p) { st.update = p; return api; },
      delete() { return { lt: () => Promise.resolve({ error: null }), eq: () => Promise.resolve({ error: null }) }; },
      then(res, rej) { exec().then(res, rej); } };
    return api;
  }
  return { from, _tables: tables };
}
const mockSupabase = makeSupabase();
function injectCache(relPath, exportsObj) { const p = require.resolve(relPath); require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj }; }
injectCache('../src/shared/supabase', { supabase: mockSupabase });
const sent = { texts: [], buttons: [] };
injectCache('../src/modules/whatsapp/client', {
  sendTextMessage: async (to, text) => { sent.texts.push({ to, text }); return { messages: [{ id: 'w' }] }; },
  sendQuickReplyButtons: async (to, text) => { sent.buttons.push({ to, text }); return { messages: [{ id: 'w' }] }; },
  downloadMedia: async () => Buffer.from(''), sendTypingIndicator: async () => {}, sendTemplate: async () => ({}),
});
injectCache('../src/modules/calls/pipeline', { processCall: async () => ({}) });
const sessionStore = require('../src/modules/whatsapp/session-store');
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const closers = require('../src/modules/snapss/closers');
const trieur = require('../src/modules/snapss/trieur');
const tunnel = require('../src/modules/snapss/tunnel');
closers._setClosersForTest(new Map([[CLOSER.numero, { snapss_api_key: CLOSER.apiKey, nom: CLOSER.nom }]]));
// Pas de réseau au « go » : cache injecté à la main, sync neutralisée.
trieur.startSync = () => {};
trieur.refreshCache = async () => ({});

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}`); } }
const lastText = () => (sent.texts[sent.texts.length - 1] || {}).text || '';

async function main() {
  // 1 — sprint actif : « stop » → décompte + tunnel/états temporaires vidés
  console.log('\n[1] stop pendant un sprint : décompte + nettoyage');
  mockSupabase._tables.prospects.push({ ...L1 }, { ...L2 }, { ...L3 });
  trieur._setCacheForTest([{ ...L1 }, { ...L2 }, { ...L3 }], true, CLOSER);
  // Sprint de 4 : L1 traité (nrp), L2 passé (dans reportes), L3 + l4 fictif restants actifs.
  await sessionStore.saveSession(FROM, {
    state: 'idle',
    tunnel: { ids: [L3.id, 'l4'], n: 4, counts: { repondu: 0, nrp: 1, passer: 1 }, passStreak: 0, reportes: [L2.id], premieresVues: [], started_at: Date.now() },
    tunnel_traites: [L1.id], tunnel_passes: [L2.id],
  });
  sent.texts.length = 0;
  check('« stop » consommé', await tunnel.handleTunnelText(FROM, 'stop'));
  check('décompte : 1 traité, 1 passé, 3 restants', /1 traité,/.test(lastText()) && /1 passé,/.test(lastText()) && /3 restants/.test(lastText()));
  let s = await sessionStore.getSession(FROM);
  check('tunnel supprimé', !s.tunnel);
  check('tunnel_traites vidé', !s.tunnel_traites);
  check('tunnel_passes vidé', !s.tunnel_passes);
  check('state = idle', s.state === 'idle');

  // 2 — « go 3 » après stop : le lead appelé aujourd'hui ne revient PAS, le « passé » revient
  console.log('\n[2] go après stop : garde « appelé aujourd\'hui » intacte');
  trieur._setCacheForTest([
    { ...L1, dernier_appel_at: new Date().toISOString() }, // traité aujourd'hui → exclu par la garde en base
    { ...L2 }, { ...L3 },
  ], true, CLOSER);
  sent.texts.length = 0;
  check('« go 3 » consommé', await tunnel.handleTunnelText(FROM, 'go 3'));
  s = await sessionStore.getSession(FROM);
  check('sprint relancé', !!(s.tunnel && s.tunnel.ids));
  check('L1 (appelé aujourd\'hui) absent', !(s.tunnel.ids.includes(L1.id)));
  check('L2 (ex-passé) redevenu proposable', s.tunnel.ids.includes(L2.id));
  check('L3 présent', s.tunnel.ids.includes(L3.id));

  // 3 — variantes reconnues + stop sans sprint
  console.log('\n[3] variantes + hors sprint');
  check('« stop sprint » consommé (sprint actif)', await tunnel.handleTunnelText(FROM, 'stop sprint'));
  s = await sessionStore.getSession(FROM);
  check('tunnel bien arrêté', !s.tunnel);
  check('« stop sprint » sans sprint → message dédié', await tunnel.handleTunnelText(FROM, 'stop sprint') && /Pas de sprint en cours/.test(lastText()));
  check('« stop » nu sans sprint → NON consommé (laissé aux autres flux)', !(await tunnel.handleTunnelText(FROM, 'stop')));
  check('« arrête le sprint » reconnu', await tunnel.handleTunnelText(FROM, 'arrête le sprint') && /Pas de sprint en cours/.test(lastText()));

  // 4 — attente_nombre_leads : « stop » annule la question
  console.log('\n[4] stop pendant « combien de leads ? »');
  await tunnel.handleTunnelText(FROM, 'go');
  s = await sessionStore.getSession(FROM);
  check('état attente_nombre_leads armé', s.state === 'attente_nombre_leads');
  check('« stop » consommé', await tunnel.handleTunnelText(FROM, 'stop'));
  s = await sessionStore.getSession(FROM);
  check('question annulée, state idle', s.state === 'idle' && /annulé/.test(lastText()));

  // 5 — attente_vocal_repondu : « stop » garde son sens local (annule l'attente, sprint intact)
  console.log('\n[5] stop pendant l\'attente du vocal Répondu');
  await sessionStore.saveSession(FROM, {
    state: 'attente_vocal_repondu', tunnel_lead_id: L3.id,
    tunnel: { ids: [L3.id], n: 1, counts: { repondu: 0, nrp: 0, passer: 0 }, passStreak: 0, reportes: [], premieresVues: [], started_at: Date.now() },
    tunnel_traites: [], tunnel_passes: [],
  });
  check('« stop » consommé', await tunnel.handleTunnelText(FROM, 'stop'));
  s = await sessionStore.getSession(FROM);
  check('sprint TOUJOURS actif (seule l\'attente du vocal est annulée)', !!s.tunnel && s.tunnel.ids[0] === L3.id);

  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  trieur.stopSync();
  process.exit(fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
