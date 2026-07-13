/**
 * scripts/test-tunnel-frustrations.js — Frustrations client dans le message de sprint.
 *
 * Mocks : global.fetch (GET /leads/:id contrôlé par lead), Supabase (in-memory, updates tracés),
 * client WhatsApp (capture), pipeline calls (stub). On vérifie :
 *   0. helpers frustrations.js (codes exploitables + libellés, tolérance null/chaîne/inconnu)
 *   A. rendu liste à puces SOUS le segment, libellés corrects, UN SEUL GET /leads/:id (piggyback note)
 *   B. frustrations vides côté API → warning clair, aucun bloc affiché, aucune écriture
 *   C. fetch KO → message ENVOYÉ quand même (non bloquant) + warning + repli sur la valeur persistée
 *   D. persistance jsonb : liste écrite si différente de la base, PAS de ré-écriture si identique
 *
 * Lancer : node scripts/test-tunnel-frustrations.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'off';

const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;

// Contrôle par snapss_id : frustrations renvoyées par GET /leads/:id, et échec forcé.
const FRUS_BY_SNAPSS = {};   // snapss_id → array (ou undefined)
const FAIL_DETAIL = new Set(); // snapss_id → le GET /leads/:id renvoie 500
let detailFetches = 0;

global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname.replace(/^.*\/api/, '');
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  const md = path.match(/^\/leads\/([^/]+)$/);
  if (method === 'GET' && md) {
    const id = decodeURIComponent(md[1]);
    detailFetches++;
    if (FAIL_DETAIL.has(id)) return { ok: false, status: 500, json: async () => ({}), text: async () => 'boom' };
    return ok({ lead: { statut: 'NRP_1', frustrations: FRUS_BY_SNAPSS[id] }, notes: [], deal: null });
  }
  if (method === 'GET' && path === '/me') return ok({ nom: CLOSER.nom });
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'nf' };
};

// ------------------------------------------------- mock Supabase (updates tracés)
const updates = []; // { table, payload }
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
      if (st.update) { out.forEach((r) => Object.assign(r, st.update)); return Promise.resolve({ data: out, error: null }); }
      if (st.single) return Promise.resolve({ data: out[0] || null, error: null });
      if (st.limitN != null) out = out.slice(0, st.limitN);
      return Promise.resolve({ data: out, error: null });
    };
    const api = {
      select() { return api; },
      in() { return api; }, not() { return api; }, gte() { return api; }, order() { return api; }, range() { return api; },
      eq(c, v) { st.filters.push([c, v]); return api; },
      limit(n) { st.limitN = n; return api; },
      maybeSingle() { st.single = true; return exec(); },
      upsert(r, o) { st.upsert = Array.isArray(r) ? r : [r]; st.onConflict = o && o.onConflict; return exec(); },
      update(p) { st.update = p; updates.push({ table, payload: p }); return api; },
      delete() { return { lt: () => Promise.resolve({ error: null }), eq: () => Promise.resolve({ error: null }) }; },
      then(res, rej) { exec().then(res, rej); },
    };
    return api;
  }
  return { from, _tables: tables };
}
const mockSupabase = makeSupabase();
function injectCache(relPath, exportsObj) {
  const p = require.resolve(relPath);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
}
injectCache('../src/shared/supabase', { supabase: mockSupabase });

const sent = { buttons: [] };
injectCache('../src/modules/whatsapp/client', {
  sendTextMessage: async () => ({}),
  sendQuickReplyButtons: async (to, body, buttons) => { sent.buttons.push({ to, body, buttons }); return { messages: [{ id: 'w' }] }; },
  downloadMedia: async () => Buffer.from(''), sendTypingIndicator: async () => {}, sendTemplate: async () => ({}),
});
injectCache('../src/modules/calls/pipeline', { processCall: async () => ({}) });

const sessionStore = require('../src/modules/whatsapp/session-store');
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const frustrations = require('../src/modules/snapss/frustrations');
const tunnel = require('../src/modules/snapss/tunnel');

// ---------------------------------------------------------- capture des warnings
const warns = [];
const _warn = console.warn;
console.warn = (...a) => { warns.push(a.join(' ')); };

// ------------------------------------------------------------- mini-harness
let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; _warn(`  ✅ ${name}`); } else { fail++; _warn(`  ❌ ${name}`); } }
const body = () => (sent.buttons[sent.buttons.length - 1] || {}).body || '';
const dbFrus = (id) => { const r = mockSupabase._tables.prospects.find((p) => p.id === id); return r && r.frustrations; };

/** Session minimale pour showCurrentLead : file = [prospectId]. */
function sessionFor(id) { return { state: 'idle', tunnel: { ids: [id], n: 1, premieresVues: [] } }; }

function seedProspect(row) {
  const i = mockSupabase._tables.prospects.findIndex((p) => p.id === row.id);
  if (i >= 0) mockSupabase._tables.prospects[i] = { ...row }; else mockSupabase._tables.prospects.push({ ...row });
}

async function main() {
  // 0 — helpers purs
  _warn('\n[0] Helpers frustrations.js');
  check('frustrationCodes filtre vides/non-string', JSON.stringify(frustrations.frustrationCodes(['paper_card', '', null, 'no_loyalty'])) === JSON.stringify(['paper_card', 'no_loyalty']));
  check('frustrationCodes(chaîne) = [] (jsonb array only)', frustrations.frustrationCodes('paper_card').length === 0);
  check('frustrationCodes(null) = []', frustrations.frustrationCodes(null).length === 0);
  check('frustrationLabels mappe les codes connus', JSON.stringify(frustrations.frustrationLabels(['paper_card', 'no_loyalty'])) === JSON.stringify(['Carte de fidélité papier', 'Pas de programme de fidélité']));
  check('frustrationLabels garde un code inconnu tel quel', JSON.stringify(frustrations.frustrationLabels(['xyz'])) === JSON.stringify(['xyz']));

  // A — rendu liste à puces sous le segment + 1 seul fetch
  _warn('\n[A] Rendu liste à puces sous le segment, piggyback 1 seul GET /leads/:id');
  seedProspect({ id: 'p1', snapss_id: 'snap1', nom_entreprise: 'Alpha', statut: 'NRP_1', metier: 'coiffeur', segment: 'Gratuit + carte', frustrations: null });
  FRUS_BY_SNAPSS.snap1 = ['paper_card', 'no_loyalty'];
  sent.buttons.length = 0; warns.length = 0; updates.length = 0; detailFetches = 0;
  await tunnel.showCurrentLead(FROM, sessionFor('p1'), CLOSER);
  const bA = body();
  const linesA = bA.split('\n');
  const iSeg = linesA.findIndex((l) => l.includes('Gratuit + carte'));
  const iFru = linesA.findIndex((l) => l.includes('😤 Frustrations'));
  const iNote = linesA.findIndex((l) => l.startsWith('🗒️'));
  check('bloc « 😤 Frustrations » présent', iFru >= 0);
  check('sous la ligne segment, au-dessus de la note', iSeg >= 0 && iFru > iSeg && iNote > iFru);
  check('puce « Carte de fidélité papier »', bA.includes(' • Carte de fidélité papier'));
  check('puce « Pas de programme de fidélité »', bA.includes(' • Pas de programme de fidélité'));
  check('UN SEUL GET /leads/:id (note + frustrations partagent l\'appel)', detailFetches === 1);
  check('persistée en base (jsonb liste de chaînes)', JSON.stringify(dbFrus('p1')) === JSON.stringify(['paper_card', 'no_loyalty']));

  // B — frustrations vides → warning + aucun bloc + aucune écriture
  _warn('\n[B] Frustrations vides côté API → warning, rien affiché, rien écrit');
  seedProspect({ id: 'p2', snapss_id: 'snap2', nom_entreprise: 'Bravo', statut: 'NRP_1', metier: 'restaurant', segment: null, frustrations: null });
  FRUS_BY_SNAPSS.snap2 = [];
  sent.buttons.length = 0; warns.length = 0; updates.length = 0;
  await tunnel.showCurrentLead(FROM, sessionFor('p2'), CLOSER);
  check('aucun bloc frustrations', !body().includes('😤'));
  check('warning « frustrations vides » loggé', warns.some((w) => /frustrations vides pour lead snap2/.test(w)));
  check('aucune écriture prospects (rien à persister)', !updates.some((u) => u.table === 'prospects'));

  // C — fetch KO → message envoyé quand même + warning + repli valeur persistée
  _warn('\n[C] Fetch KO → envoi NON bloqué + warning + repli sur la base');
  seedProspect({ id: 'p3', snapss_id: 'snap3', nom_entreprise: 'Charlie', statut: 'NRP_1', metier: 'institut', segment: null, frustrations: ['promos_no_impact'] });
  FAIL_DETAIL.add('snap3');
  sent.buttons.length = 0; warns.length = 0; updates.length = 0;
  await tunnel.showCurrentLead(FROM, sessionFor('p3'), CLOSER);
  check('message de lead ENVOYÉ malgré le fetch KO', sent.buttons.length === 1);
  check('warning « GET /leads/:id KO » loggé (suivi taux de succès)', warns.some((w) => /GET \/leads\/:id KO pour lead snap3/.test(w)));
  check('repli : frustration persistée affichée', body().includes(' • Promos sans impact'));
  check('aucune ré-écriture sur repli', !updates.some((u) => u.table === 'prospects'));
  FAIL_DETAIL.delete('snap3');

  // D — pas de ré-écriture si identique à la base
  _warn('\n[D] Persistance jsonb : pas de ré-écriture si identique');
  seedProspect({ id: 'p4', snapss_id: 'snap4', nom_entreprise: 'Delta', statut: 'NRP_1', metier: 'coiffeur', segment: null, frustrations: ['no_return'] });
  FRUS_BY_SNAPSS.snap4 = ['no_return']; // identique à la base
  sent.buttons.length = 0; warns.length = 0; updates.length = 0;
  await tunnel.showCurrentLead(FROM, sessionFor('p4'), CLOSER);
  check('rendu OK', body().includes(' • Clients qui ne reviennent pas'));
  check('AUCUNE écriture (valeur inchangée)', !updates.some((u) => u.table === 'prospects'));
  // et ré-écriture SI différent
  FRUS_BY_SNAPSS.snap4 = ['no_return', 'no_communication'];
  updates.length = 0;
  await tunnel.showCurrentLead(FROM, sessionFor('p4'), CLOSER);
  check('écriture quand la liste change', updates.some((u) => u.table === 'prospects' && JSON.stringify(u.payload.frustrations) === JSON.stringify(['no_return', 'no_communication'])));

  console.warn = _warn;
  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  const trieur = require('../src/modules/snapss/trieur');
  trieur.stopSync();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.warn = _warn; console.error('CRASH test:', e); process.exit(1); });
