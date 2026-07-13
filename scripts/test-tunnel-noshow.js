/**
 * scripts/test-tunnel-noshow.js — Déduction NO_SHOW au clic NRP (F1d).
 *
 * Un lead en RDV_PRIS + clic NRP → écrit NO_SHOW (rdv manqué), pas NRP_1. Un lead PAS en RDV_PRIS
 * → incrément NRP normal. Vérifie la fonction pure (crm-sync.resolveNrpClick) ET le chemin tunnel
 * (bouton NRP → écriture CRM). Mocks : fetch, Supabase, client WhatsApp, pipeline.
 *
 * Lancer : node scripts/test-tunnel-noshow.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'on'; // TEST ONLY : autorise l'écriture pour capturer le statut écrit

const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;
const RDV = { id: 'pr', snapss_id: 'snapRdv', nom_entreprise: 'RdvCorp', statut: 'RDV_PRIS', metier: 'restaurant' };
const NRP = { id: 'pn', snapss_id: 'snapNrp', nom_entreprise: 'NrpCorp', statut: 'NRP_1', metier: 'coiffeur' };

const writes = [];
function bearer(h) { return String((h && (h.Authorization || h.authorization)) || '').replace(/^Bearer\s+/i, ''); }
global.fetch = async (url, opts = {}) => {
  const u = new URL(url); const path = u.pathname.replace(/^.*\/api/, '');
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: {}, notes: [], deal: null });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) {
    writes.push({ method, path, key: bearer(opts.headers), body: opts.body ? JSON.parse(opts.body) : null });
    return ok({ ok: true });
  }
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
const sent = { texts: [] };
injectCache('../src/modules/whatsapp/client', {
  sendTextMessage: async (to, text) => { sent.texts.push({ to, text }); return { messages: [{ id: 'w' }] }; },
  sendQuickReplyButtons: async () => ({ messages: [{ id: 'w' }] }), downloadMedia: async () => Buffer.from(''), sendTypingIndicator: async () => {}, sendTemplate: async () => ({}),
});
injectCache('../src/modules/calls/pipeline', { processCall: async () => ({}) });
const sessionStore = require('../src/modules/whatsapp/session-store');
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const closers = require('../src/modules/snapss/closers');
const trieur = require('../src/modules/snapss/trieur');
const crmSync = require('../src/modules/snapss/crm-sync');
const tunnel = require('../src/modules/snapss/tunnel');
closers._setClosersForTest(new Map([[CLOSER.numero, { snapss_api_key: CLOSER.apiKey, nom: CLOSER.nom }]]));

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}`); } }
const statusWriteFor = (snap) => writes.find((w) => w.path.includes(snap) && w.path.endsWith('/status'));

async function seed() {
  mockSupabase._tables.prospects.length = 0;
  mockSupabase._tables.prospects.push({ ...RDV }, { ...NRP });
  mockSupabase._tables.sessions_whatsapp.length = 0;
  trieur._setCacheForTest([{ ...RDV }, { ...NRP }], true, CLOSER);
  await sessionStore.saveSession(FROM, { state: 'idle', tunnel: { ids: [RDV.id, NRP.id], n: 2, counts: { repondu: 0, nrp: 0, passer: 0 }, passStreak: 0, reportes: [], premieresVues: [], started_at: Date.now() }, tunnel_traites: [], tunnel_passes: [] });
  writes.length = 0; sent.texts.length = 0;
}

async function main() {
  // 0 — fonction pure
  console.log('\n[0] resolveNrpClick (déterministe)');
  check('RDV_PRIS → NO_SHOW', crmSync.resolveNrpClick('RDV_PRIS') === 'NO_SHOW');
  check('NRP_1 → NRP_2', crmSync.resolveNrpClick('NRP_1') === 'NRP_2');
  check('NRP_2 → NRP_3', crmSync.resolveNrpClick('NRP_2') === 'NRP_3');
  check('NRP_3 → NRP_3 (plancher)', crmSync.resolveNrpClick('NRP_3') === 'NRP_3');
  check('NOUVEAU → NRP_1', crmSync.resolveNrpClick('NOUVEAU') === 'NRP_1');
  check('APPELER → NRP_1', crmSync.resolveNrpClick('APPELER') === 'NRP_1');
  check('null → NRP_1', crmSync.resolveNrpClick(null) === 'NRP_1');

  // 1 — NRP sur un RDV_PRIS → NO_SHOW écrit au CRM
  console.log('\n[1] Tunnel : NRP sur RDV_PRIS → NO_SHOW');
  await seed();
  await tunnel.handleTunnelButton(FROM, `tunnel_nrp_${RDV.id}`);
  const wRdv = statusWriteFor('snapRdv');
  check('PATCH statut envoyé pour snapRdv', !!wRdv);
  check('statut écrit = NO_SHOW (pas NRP_1)', wRdv && wRdv.body && wRdv.body.statut === 'NO_SHOW');
  check('message annonce NO_SHOW (rdv manqué)', sent.texts.some((m) => /NO_SHOW/.test(m.text) && /manqué/i.test(m.text)));
  check('statut local mis à NO_SHOW', mockSupabase._tables.prospects.find((p) => p.id === 'pr').statut === 'NO_SHOW');
  const sAfter = await sessionStore.getSession(FROM);
  check('lead avancé (NRP courant maintenant)', sAfter.tunnel.ids[0] === NRP.id);

  // 2 — NRP sur un lead PAS en RDV_PRIS → incrément normal
  console.log('\n[2] Tunnel : NRP sur NRP_1 → NRP_2 (comportement normal)');
  await seed();
  await tunnel.handleTunnelButton(FROM, `tunnel_nrp_${NRP.id}`); // NRP.id n'est pas en tête (RDV l'est) → périmé ?
  // RDV est en tête de file : on traite d'abord le lead courant. Pour tester NRP normal, on cible le lead courant.
  // Reseed avec NRP seul en tête :
  await seed();
  await sessionStore.saveSession(FROM, { state: 'idle', tunnel: { ids: [NRP.id], n: 1, counts: { repondu: 0, nrp: 0, passer: 0 }, passStreak: 0, reportes: [], premieresVues: [], started_at: Date.now() }, tunnel_traites: [], tunnel_passes: [] });
  writes.length = 0; sent.texts.length = 0;
  await tunnel.handleTunnelButton(FROM, `tunnel_nrp_${NRP.id}`);
  const wNrp = statusWriteFor('snapNrp');
  check('statut écrit = NRP_2 (incrément normal)', wNrp && wNrp.body && wNrp.body.statut === 'NRP_2');
  check('pas de « manqué » dans le message', sent.texts.some((m) => /NRP_2/.test(m.text)) && !sent.texts.some((m) => /manqué/i.test(m.text)));

  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  trieur.stopSync();
  process.exit(fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
