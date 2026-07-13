/**
 * scripts/test-multi-closer.js — Prouve l'isolation multi-closer avec des clés MOCKÉES.
 *
 * Aucune vraie clé, aucun appel réseau réel, aucune écriture réelle : `global.fetch` et
 * Supabase sont mockés en mémoire. Simule 3 closers (3 numéros, 3 clés) et vérifie :
 *   1. numéro → bonne clé + bon nom ; numéro inconnu → refus propre (aucun accès)
 *   2. chacun voit SES leads (source API + snapshot par bucket + cache trieur isolés)
 *   3. snapshot vide → RIEN (fail-closed), jamais la table partagée
 *   4. chacun signe de SON nom (GET /me sous SA clé)
 *   5. écritures CRM sous la BONNE clé (Authorization Bearer du closer)
 *   6. sessions non mélangées (isolées par numéro WhatsApp)
 *
 * Lancer : node scripts/test-multi-closer.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

// --------------------------------------------------------------- env de test
process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'on'; // TEST ONLY : autorise l'écriture pour vérifier le routage de clé

// --------------------------------------------------------- 3 closers mockés
const A = { numero: '33600000001', apiKey: 'KEY_ALPHA', nom: 'Alice' };
const B = { numero: '33600000002', apiKey: 'KEY_BRAVO', nom: 'Bob' };
const C = { numero: '33600000003', apiKey: 'KEY_CHARLIE', nom: 'Chloé' };
const UNKNOWN_NUM = '33699999999';

// Leads distincts PAR CLÉ (chaque clé ne « voit » que les siens, comme l'API réelle).
const LEADS_BY_KEY = {
  KEY_ALPHA:   [{ id: 'snapA1', entreprise: 'Alpha Coif', statut: 'NOUVEAU', metier: 'coiffeur' }],
  KEY_BRAVO:   [{ id: 'snapB1', entreprise: 'Bravo Resto', statut: 'NOUVEAU', metier: 'restaurant' }],
  KEY_CHARLIE: [{ id: 'snapC1', entreprise: 'Charlie Spa', statut: 'NOUVEAU', metier: 'institut' }],
};
const NAME_BY_KEY = { KEY_ALPHA: 'Alice', KEY_BRAVO: 'Bob', KEY_CHARLIE: 'Chloé', ENVKEY_fallback: 'EnvUser' };

// --------------------------------------------------------- mock global.fetch
const writes = []; // écritures CRM capturées : { method, path, key, body }
function bearer(headers) {
  const h = (headers && (headers.Authorization || headers.authorization)) || '';
  return String(h).replace(/^Bearer\s+/i, '');
}
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname.replace(/^.*\/api/, ''); // garde la partie après /api
  const key = bearer(opts.headers);
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });

  if (method === 'GET' && path === '/me') return ok({ nom: NAME_BY_KEY[key] || null });
  if (method === 'GET' && path === '/leads') return ok(LEADS_BY_KEY[key] || []);
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: {}, notes: [], deal: null });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) {
    writes.push({ method, path, key, body: opts.body ? JSON.parse(opts.body) : null });
    return ok({ ok: true });
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
};

// ------------------------------------------------- mock Supabase (in-memory)
// Injecté dans le require cache AVANT de charger les modules qui le consomment.
function makeSupabase() {
  const tables = { prospects: [], sessions_whatsapp: [] };
  function from(table) {
    if (!tables[table]) tables[table] = [];
    const rows = tables[table];
    const st = { filters: [], upsert: null, onConflict: null, update: null, single: false, limitN: null };
    const exec = () => {
      if (st.upsert) {
        for (const nr of st.upsert) {
          const i = rows.findIndex((x) => x[st.onConflict] === nr[st.onConflict]);
          if (i >= 0) rows[i] = { ...rows[i], ...nr }; else rows.push({ ...nr });
        }
        return Promise.resolve({ data: null, error: null });
      }
      let out = rows.filter((r) => st.filters.every(([c, v]) => r[c] === v));
      if (st.update) { out.forEach((r) => Object.assign(r, st.update)); return Promise.resolve({ data: null, error: null }); }
      if (st.single) return Promise.resolve({ data: out[0] || null, error: null });
      if (st.limitN != null) out = out.slice(0, st.limitN);
      return Promise.resolve({ data: out, error: null });
    };
    const api = {
      select() { return api; },
      in() { return api; },
      not() { return api; },
      gte() { return api; },
      order() { return api; },
      range() { return api; },
      eq(c, v) { st.filters.push([c, v]); return api; },
      limit(n) { st.limitN = n; return api; },
      maybeSingle() { st.single = true; return exec(); },
      upsert(r, opts) { st.upsert = Array.isArray(r) ? r : [r]; st.onConflict = opts && opts.onConflict; return exec(); },
      update(p) { st.update = p; return api; },
      delete() { st.update = null; return { lt: () => Promise.resolve({ error: null }), eq: () => Promise.resolve({ error: null }) }; },
      then(res, rej) { exec().then(res, rej); },
    };
    return api;
  }
  return { from, _tables: tables };
}
const mockSupabase = makeSupabase();
const supabasePath = require.resolve('../src/shared/supabase');
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: { supabase: mockSupabase } };

// ------------------------------------------------------------- mini-harness
let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}`); }
}

// ------------------------------------------------------------------ modules
const closers = require('../src/modules/snapss/closers');
const client = require('../src/modules/snapss/client');
const sync = require('../src/modules/snapss/sync');
const { scopeToLive } = require('../src/modules/snapss/briefing');
const trieur = require('../src/modules/snapss/trieur');
const crmSync = require('../src/modules/snapss/crm-sync');
const sessionStore = require('../src/modules/whatsapp/session-store');

// Table `closers` simulée (aucune vraie clé en base).
closers._setClosersForTest(new Map([
  [A.numero, { snapss_api_key: A.apiKey, nom: A.nom }],
  [B.numero, { snapss_api_key: B.apiKey, nom: B.nom }],
  [C.numero, { snapss_api_key: C.apiKey, nom: C.nom, actif: false }], // Chloé désactivée → traitée comme inconnue
]));

async function main() {
  // 1 — résolution numéro → closer
  console.log('\n[1] Résolution numéro → clé/nom (+ refus strict)');
  const rA = await closers.resolveCloser(A.numero);
  const rB = await closers.resolveCloser(B.numero);
  const rC = await closers.resolveCloser(C.numero);
  const rU = await closers.resolveCloser(UNKNOWN_NUM);
  check('Alice → sa clé + son nom', rA.closer && rA.closer.apiKey === 'KEY_ALPHA' && rA.closer.nom === 'Alice');
  check('Bob → sa clé + son nom', rB.closer && rB.closer.apiKey === 'KEY_BRAVO' && rB.closer.nom === 'Bob');
  check('closer désactivé (actif=false) → refus', rC.closer === null && rC.reason === 'unknown');
  check('numéro inconnu → refus propre (aucun accès)', rU.closer === null && rU.reason === 'unknown');
  check('message « non reconnu » disponible', typeof closers.UNKNOWN_MSG === 'string' && closers.UNKNOWN_MSG.length > 0);

  // 2 — lecture API : chacun ne voit QUE ses leads (source)
  console.log('\n[2] Lecture API : chacun ne voit que SES leads');
  const leadsA = await client.getLeads(A.apiKey);
  const leadsB = await client.getLeads(B.apiKey);
  check('Alice lit Alpha uniquement', leadsA.length === 1 && leadsA[0].id === 'snapA1');
  check('Bob lit Bravo uniquement', leadsB.length === 1 && leadsB[0].id === 'snapB1');
  check('Alice ne voit AUCUN lead de Bob', !leadsA.some((l) => l.id === 'snapB1'));

  // 3 — sync par closer : snapshots isolés par bucket
  console.log('\n[3] Snapshot « mes leads » isolé par closer (bucket)');
  await sync.syncLeads(A);
  await sync.syncLeads(B);
  const snapA = sync.getLiveSnapshot(A.numero);
  const snapB = sync.getLiveSnapshot(B.numero);
  check('snapshot Alice = {snapA1}', snapA.ids && snapA.ids.has('snapA1') && !snapA.ids.has('snapB1'));
  check('snapshot Bob = {snapB1}', snapB.ids && snapB.ids.has('snapB1') && !snapB.ids.has('snapA1'));

  // 3bis — fail-closed : snapshot vide → RIEN (jamais la table partagée)
  console.log('\n[3bis] Fail-closed : snapshot vide → aucun lead (jamais la table entière)');
  const tousLesLeads = [{ snapss_id: 'snapA1' }, { snapss_id: 'snapB1' }, { snapss_id: 'snapC1' }];
  check('snapshot null → []', scopeToLive(tousLesLeads, { ids: null }).length === 0);
  check('snapshot vide → []', scopeToLive(tousLesLeads, { ids: new Set() }).length === 0);
  check('snapshot Alice → seulement snapA1', (() => {
    const out = scopeToLive(tousLesLeads, { ids: new Set(['snapA1']) });
    return out.length === 1 && out[0].snapss_id === 'snapA1';
  })());

  // 4 — trieur : file par closer (cache isolé)
  console.log('\n[4] Trieur : chacun sa file (cache par closer)');
  trieur._setCacheForTest([{ id: 'p_a', statut: 'NOUVEAU', metier: null, created_at: '2026-07-01T09:00:00Z' }], true, A);
  trieur._setCacheForTest([{ id: 'p_b', statut: 'NOUVEAU', metier: null, created_at: '2026-07-01T09:00:00Z' }], true, B);
  const fileA = trieur.getFileAppels(A, new Date('2026-07-13T10:00:00Z'));
  const fileB = trieur.getFileAppels(B, new Date('2026-07-13T10:00:00Z'));
  const fileUnknown = trieur.getFileAppels({ numero: UNKNOWN_NUM }, new Date('2026-07-13T10:00:00Z'));
  check('file Alice = ses leads', fileA.length === 1 && fileA[0].id === 'p_a');
  check('file Bob = ses leads', fileB.length === 1 && fileB[0].id === 'p_b');
  check('Alice ne voit pas le lead de Bob', !fileA.some((l) => l.id === 'p_b'));
  check('closer sans cache → file vide (jamais celle d\'un autre)', fileUnknown.length === 0);

  // 5 — signature : GET /me sous la clé du closer
  console.log('\n[5] Signature : chacun signe de SON nom (GET /me sous sa clé)');
  const nomA = await client.getCloserName(A.apiKey);
  const nomB = await client.getCloserName(B.apiKey);
  check('Alice signe « Alice »', nomA === 'Alice');
  check('Bob signe « Bob »', nomB === 'Bob');
  check('les deux signatures diffèrent', nomA !== nomB);

  // 6 — écritures CRM sous la BONNE clé
  console.log('\n[6] Écritures CRM sous la bonne clé (Authorization Bearer)');
  mockSupabase._tables.prospects.push({ id: 'pA', snapss_id: 'snapA1', statut: 'NOUVEAU' });
  mockSupabase._tables.prospects.push({ id: 'pB', snapss_id: 'snapB1', statut: 'NOUVEAU' });
  writes.length = 0;
  await crmSync.writeStatut('pA', 'NRP_1', A);
  await crmSync.writeStatut('pB', 'NRP_1', B);
  const wA = writes.find((w) => w.path.includes('snapA1'));
  const wB = writes.find((w) => w.path.includes('snapB1'));
  check('statut de snapA1 écrit sous la clé d\'Alice', wA && wA.key === 'KEY_ALPHA');
  check('statut de snapB1 écrit sous la clé de Bob', wB && wB.key === 'KEY_BRAVO');
  check('aucune écriture croisée (Alice n\'écrit pas sous la clé de Bob)', !writes.some((w) => w.path.includes('snapA1') && w.key === 'KEY_BRAVO'));

  // 7 — sessions isolées par numéro
  console.log('\n[7] Sessions isolées par numéro WhatsApp');
  await sessionStore.saveSession(A.numero, { state: 'idle', tunnel_traites: ['lead_a1'] });
  await sessionStore.saveSession(B.numero, { state: 'idle', tunnel_traites: ['lead_b1'] });
  const sA = await sessionStore.getSession(A.numero);
  const sB = await sessionStore.getSession(B.numero);
  check('session Alice garde SES traités', Array.isArray(sA.tunnel_traites) && sA.tunnel_traites[0] === 'lead_a1');
  check('session Bob garde SES traités', Array.isArray(sB.tunnel_traites) && sB.tunnel_traites[0] === 'lead_b1');
  check('sessions non mélangées', !sA.tunnel_traites.includes('lead_b1'));

  // ------------------------------------------------------------- verdict
  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  trieur.stopSync(); // coupe tous les timers de sync
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
