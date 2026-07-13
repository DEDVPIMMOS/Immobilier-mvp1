/**
 * scripts/test-tunnel-gagne.js — Rotation des clients GAGNE dans le sprint (F2a).
 *
 * Deux volets :
 *   TRIEUR (pur) : gagneRotationDue (null/aujourd'hui/3j/2j) + trierFile (un GAGNE dû rentre EN BAS
 *                  de la file dans sa fenêtre, un GAGNE non-dû ou hors fenêtre est exclu).
 *   TUNNEL       : un GAGNE affiche la carte « suivi client » (boutons Suivi fait / Passer, PAS le flux
 *                  pipeline), et « Suivi fait » réarme la rotation (date locale) SANS écrire de statut CRM.
 *
 * Lancer : node scripts/test-tunnel-gagne.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'on'; // pour prouver qu'un « Suivi fait » n'écrit AUCUN statut malgré tout

const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;

const writes = [];
function bearer(h) { return String((h && (h.Authorization || h.authorization)) || '').replace(/^Bearer\s+/i, ''); }
global.fetch = async (url, opts = {}) => {
  const u = new URL(url); const path = u.pathname.replace(/^.*\/api/, '');
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: { statut: 'GAGNE', frustrations: [] }, notes: [], deal: { mrr: 35 } });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) { writes.push({ method, path, key: bearer(opts.headers), body: opts.body ? JSON.parse(opts.body) : null }); return ok({ ok: true }); }
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'nf' };
};

const updates = [];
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
      update(p) { st.update = p; updates.push({ table, payload: p }); return api; },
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
  sendQuickReplyButtons: async (to, body, buttons) => { sent.buttons.push({ to, body, buttons }); return { messages: [{ id: 'w' }] }; },
  downloadMedia: async () => Buffer.from(''), sendTypingIndicator: async () => {}, sendTemplate: async () => ({}),
});
injectCache('../src/modules/calls/pipeline', { processCall: async () => ({}) });
const sessionStore = require('../src/modules/whatsapp/session-store');
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const closers = require('../src/modules/snapss/closers');
const trieur = require('../src/modules/snapss/trieur');
const { parisDayStr } = require('../src/modules/snapss/rdv-time');
const tunnel = require('../src/modules/snapss/tunnel');
closers._setClosersForTest(new Map([[CLOSER.numero, { snapss_api_key: CLOSER.apiKey, nom: CLOSER.nom }]]));

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}`); } }
const lastButtons = () => sent.buttons[sent.buttons.length - 1] || {};
const btnIds = (m) => (m && m.buttons ? m.buttons.map((b) => b.id) : []);

async function main() {
  // TRIEUR — rotation pure
  console.log('\n[T] Trieur : gagneRotationDue + place dans la file');
  const now = new Date('2026-07-13T10:00:00Z'); // Paris 12:00 (jour 2026-07-13)
  check('jamais suivi (null) → dû', trieur.gagneRotationDue({ date_dernier_suivi_gagne: null }, now) === true);
  check('suivi aujourd\'hui → PAS dû', trieur.gagneRotationDue({ date_dernier_suivi_gagne: '2026-07-13' }, now) === false);
  check('suivi il y a 3 j → dû', trieur.gagneRotationDue({ date_dernier_suivi_gagne: '2026-07-10' }, now) === true);
  check('suivi il y a 2 j → PAS dû', trieur.gagneRotationDue({ date_dernier_suivi_gagne: '2026-07-11' }, now) === false);

  const leads = [
    { id: 'n1', snapss_id: 's_n1', statut: 'NOUVEAU', metier: null, created_at: '2026-07-01T09:00:00Z' },
    { id: 'g_due', snapss_id: 's_gd', statut: 'GAGNE', metier: null, date_dernier_suivi_gagne: null, created_at: '2026-06-01T09:00:00Z' }, // dû, journée → in
    { id: 'g_recent', snapss_id: 's_gr', statut: 'GAGNE', metier: null, date_dernier_suivi_gagne: '2026-07-13', created_at: '2026-06-01T09:00:00Z' }, // pas dû
    { id: 'g_oow', snapss_id: 's_go', statut: 'GAGNE', metier: 'restaurant', date_dernier_suivi_gagne: null, created_at: '2026-06-01T09:00:00Z' }, // dû mais hors fenêtre (12h)
  ];
  const file = trieur.trierFile(leads, now).map((l) => l.id);
  check('GAGNE dû (journée) présent dans la file', file.includes('g_due'));
  check('GAGNE suivi aujourd\'hui exclu', !file.includes('g_recent'));
  check('GAGNE hors fenêtre métier exclu', !file.includes('g_oow'));
  check('GAGNE placé APRÈS le pipeline (tout en bas)', file.indexOf('g_due') > file.indexOf('n1'));

  // TUNNEL — carte suivi + « Suivi fait »
  console.log('\n[U] Tunnel : carte « suivi client » + Suivi fait (aucun statut CRM)');
  mockSupabase._tables.prospects.length = 0;
  mockSupabase._tables.prospects.push({ id: 'g1', snapss_id: 'snapG', nom_entreprise: 'Le Comptoir', nom_contact: 'Doris', statut: 'GAGNE', metier: 'restaurant', date_dernier_suivi_gagne: null });
  trieur._setCacheForTest([{ id: 'g1', statut: 'GAGNE' }], true, CLOSER);
  await sessionStore.saveSession(FROM, { state: 'idle', tunnel: { ids: ['g1'], n: 1, counts: { repondu: 0, nrp: 0, passer: 0 }, passStreak: 0, reportes: [], premieresVues: [], started_at: Date.now() }, tunnel_traites: [], tunnel_passes: [] });
  sent.buttons.length = 0; sent.texts.length = 0; writes.length = 0; updates.length = 0;

  await tunnel.showCurrentLead(FROM, await sessionStore.getSession(FROM), CLOSER);
  const menu = lastButtons();
  check('carte suivi affichée (mention client)', /client/i.test(menu.body || ''));
  check('boutons = Suivi fait + Passer (pas Répondu/NRP)', JSON.stringify(btnIds(menu)) === JSON.stringify(['tunnel_suivifait_g1', 'tunnel_passer_g1']));

  writes.length = 0; sent.texts.length = 0;
  await tunnel.handleTunnelButton(FROM, 'tunnel_suivifait_g1');
  const gRow = mockSupabase._tables.prospects.find((p) => p.id === 'g1');
  check('date_dernier_suivi_gagne remise à aujourd\'hui', gRow.date_dernier_suivi_gagne === parisDayStr(new Date()));
  check('statut CLIENT inchangé (toujours GAGNE)', gRow.statut === 'GAGNE');
  check('AUCUNE écriture de statut CRM', !writes.some((w) => w.path.endsWith('/status')));
  check('message « suivi noté » sans tiret long', sent.texts.some((m) => /suivi noté/i.test(m.text)) && sent.texts.every((m) => !m.text.includes('—')));
  // n=1 → le sprint se termine : le compteur « suivi » se lit dans le recap de fin de sprint.
  check('compté comme suivi (recap fin de sprint)', sent.texts.some((m) => /Sprint fini/.test(m.text) && /1 suivis/.test(m.text)));

  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  trieur.stopSync();
  process.exit(fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
