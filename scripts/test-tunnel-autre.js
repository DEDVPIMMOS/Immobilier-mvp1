/**
 * scripts/test-tunnel-autre.js — Tunnel : bouton « Autre… » → sous-menu Passer/Perdu/Lien.
 *
 * Aucune vraie clé, aucun réseau réel, aucune écriture réelle : global.fetch, Supabase, le client
 * WhatsApp (capture des messages) et le pipeline calls sont mockés en mémoire. On vérifie :
 *   A. « Autre… » ouvre bien le sous-menu (3 boutons : Passer/Perdu/Lien) pour LE BON lead,
 *      sans aucune écriture ni avancée.
 *   B. Le leadId est conservé entre le 1er clic (Autre) et la réponse au sous-menu (Perdu).
 *   C. Perdu écrit writeStatut(leadId,'PERDU',closer) au CRM sous la bonne clé, sans rien demander
 *      de plus (pas de formulaire, pas de justification), puis avance au lead suivant.
 *   D. Passer (depuis le sous-menu) = l'ancien Passer : aucun changement de statut, lead reporté.
 *   E. Retour (bouton LEGACY, encore présent sur d'anciens messages) réaffiche le message
 *      principal (Répondu/NRP/Autre…) sans rien changer.
 *   F. Un bouton de sous-menu périmé (lead plus courant) n'écrit RIEN et re-montre le lead courant.
 *   G. Lien (2026-07-27) → message LISTE des liens Snapss, aucune écriture, aucune avancée,
 *      le sprint reste intact (le lead courant reste le même).
 *
 * Lancer : node scripts/test-tunnel-autre.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

// --------------------------------------------------------------- env de test
process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'on'; // TEST ONLY : autorise l'écriture pour vérifier que Perdu écrit bien PERDU

// ------------------------------------------------------------ closer + leads
const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;
// 3 leads du sprint : id interne ImmOS → snapss_id (URL CRM).
const L1 = { id: 'p1', snapss_id: 'snap1', nom_entreprise: 'Alpha Coif', statut: 'NOUVEAU', metier: 'coiffeur' };
const L2 = { id: 'p2', snapss_id: 'snap2', nom_entreprise: 'Bravo Resto', statut: 'NOUVEAU', metier: 'restaurant' };
const L3 = { id: 'p3', snapss_id: 'snap3', nom_entreprise: 'Charlie Spa', statut: 'NOUVEAU', metier: 'institut' };

// --------------------------------------------------------- mock global.fetch
const writes = []; // écritures CRM capturées : { method, path, key, body }
function bearer(headers) {
  const h = (headers && (headers.Authorization || headers.authorization)) || '';
  return String(h).replace(/^Bearer\s+/i, '');
}
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname.replace(/^.*\/api/, '');
  const key = bearer(opts.headers);
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  if (method === 'GET' && path === '/me') return ok({ nom: CLOSER.nom });
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: {}, notes: [], deal: null });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) {
    writes.push({ method, path, key, body: opts.body ? JSON.parse(opts.body) : null });
    return ok({ ok: true });
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
};

// ------------------------------------------------- mock Supabase (in-memory)
function makeSupabase() {
  const tables = { prospects: [], sessions_whatsapp: [], calls: [] };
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

// ---------------------------------------- mock client WhatsApp (capture envois)
const sent = { texts: [], buttons: [], lists: [] };
const clientMock = {
  sendTextMessage: async (to, text) => { sent.texts.push({ to, text }); return { messages: [{ id: 'wamid' }] }; },
  sendQuickReplyButtons: async (to, body, buttons) => { sent.buttons.push({ to, body, buttons }); return { messages: [{ id: 'wamid' }] }; },
  sendListMessage: async (to, body, buttonText, sections) => { sent.lists.push({ to, body, buttonText, sections }); return { messages: [{ id: 'wamid' }] }; },
  downloadMedia: async () => Buffer.from(''),
  sendTypingIndicator: async () => {},
  sendTemplate: async () => ({}),
};
injectCache('../src/modules/whatsapp/client', clientMock);
// pipeline calls : stub (le chemin vocal n'est pas exercé ici, on évite de charger Deepgram/Groq).
injectCache('../src/modules/calls/pipeline', { processCall: async () => ({}) });

// ------------------------------------------------------------------ modules
const sessionStore = require('../src/modules/whatsapp/session-store');
// flows.getSession n'est qu'un proxy de session-store : on le stub pour ne pas charger toute la
// stack WhatsApp (state-handler, intent-router, cr-flow, button-handlers…).
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const closers = require('../src/modules/snapss/closers');
const trieur = require('../src/modules/snapss/trieur');
const tunnel = require('../src/modules/snapss/tunnel');

closers._setClosersForTest(new Map([[CLOSER.numero, { snapss_api_key: CLOSER.apiKey, nom: CLOSER.nom }]]));

// ------------------------------------------------------------- mini-harness
let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}`); }
}
const lastButtons = () => sent.buttons[sent.buttons.length - 1];
const btnIds = (msg) => (msg && msg.buttons ? msg.buttons.map((b) => b.id) : []);
const prospectStatut = (id) => { const r = mockSupabase._tables.prospects.find((p) => p.id === id); return r && r.statut; };

/** Remet le monde à zéro : prospects frais (statut NOUVEAU), session de sprint fraîche, captures vidées. */
async function resetWorld() {
  mockSupabase._tables.prospects.length = 0;
  mockSupabase._tables.prospects.push({ ...L1 }, { ...L2 }, { ...L3 });
  mockSupabase._tables.sessions_whatsapp.length = 0;
  trieur._setCacheForTest([{ ...L1 }, { ...L2 }, { ...L3 }], true, CLOSER);
  await sessionStore.saveSession(FROM, {
    state: 'idle',
    tunnel: {
      ids: [L1.id, L2.id, L3.id], n: 3,
      counts: { repondu: 0, nrp: 0, passer: 0 },
      passStreak: 0, reportes: [], premieresVues: [], started_at: Date.now(),
    },
    tunnel_traites: [], tunnel_passes: [],
  });
  sent.texts.length = 0;
  sent.buttons.length = 0;
  sent.lists.length = 0;
  writes.length = 0;
}

async function main() {
  // A — Autre ouvre le sous-menu pour LE BON lead, sans écriture ni avancée
  console.log('\n[A] « Autre… » ouvre le sous-menu (Passer/Perdu/Lien) du bon lead');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_autre_${L1.id}`);
  const menuA = lastButtons();
  const idsA = btnIds(menuA);
  check('sous-menu envoyé (un message à boutons)', !!menuA && menuA.buttons.length === 3);
  check('sous-menu = Passer/Perdu/Lien pour L1', idsA.includes(`tunnel_passer_${L1.id}`) && idsA.includes(`tunnel_perdu_${L1.id}`) && idsA.includes(`tunnel_lien_${L1.id}`));
  check('plus de bouton Retour dans le sous-menu', !idsA.includes(`tunnel_retour_${L1.id}`));
  check('aucune écriture CRM sur « Autre… »', writes.length === 0);
  check('aucune avancée (L1 toujours courant)', (await sessionStore.getSession(FROM)).tunnel.ids[0] === L1.id);

  // B — contexte (leadId) conservé entre le clic Autre et la réponse au sous-menu
  console.log('\n[B] Le leadId est conservé du 1er clic (Autre) jusqu\'au sous-menu');
  const carried = (menuA.buttons.find((b) => b.id.startsWith('tunnel_perdu_')) || {}).id || '';
  check('bouton Perdu du sous-menu porte bien le leadId de L1', carried === `tunnel_perdu_${L1.id}`);

  // C — Perdu écrit PERDU sans rien demander, puis avance
  console.log('\n[C] Perdu → writeStatut(L1,\'PERDU\') sans formulaire, puis lead suivant');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_perdu_${L1.id}`);
  const wPerdu = writes.find((w) => w.path.includes('snap1') && w.path.endsWith('/status'));
  check('PATCH statut envoyé pour snap1', !!wPerdu);
  check('corps = { statut: "PERDU" }', wPerdu && wPerdu.body && wPerdu.body.statut === 'PERDU');
  check('écrit sous la clé DU closer', wPerdu && wPerdu.key === CLOSER.apiKey);
  check('aucune note/justification demandée (pas de POST /note)', !writes.some((w) => w.path.endsWith('/note')));
  check('statut local L1 = PERDU', prospectStatut('p1') === 'PERDU');
  const sC = await sessionStore.getSession(FROM);
  check('avancé au lead suivant (L2 courant)', sC.tunnel.ids[0] === L2.id);
  check('L1 compté comme perdu', sC.tunnel.counts.perdu === 1);
  check('L1 marqué traité', sC.tunnel_traites.includes(L1.id));
  check('pas d\'état d\'attente de justification (idle)', sC.state === 'idle' || sC.state === undefined);
  check('lead suivant présenté (message à boutons principal)', btnIds(lastButtons()).includes(`tunnel_repondu_${L2.id}`));

  // D — Passer depuis le sous-menu = ancien Passer (aucun changement, reporté)
  console.log('\n[D] Passer (sous-menu) = comportement Passer d\'origine (aucun changement)');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_passer_${L1.id}`);
  const sD = await sessionStore.getSession(FROM);
  check('aucune écriture CRM sur Passer', writes.length === 0);
  check('statut L1 inchangé (NOUVEAU)', prospectStatut('p1') === 'NOUVEAU');
  check('L1 reporté (plus en tête, L2 courant)', sD.tunnel.ids[0] === L2.id);
  check('L1 dans les passés de session', sD.tunnel_passes.includes(L1.id));
  check('compteur passer = 1', sD.tunnel.counts.passer === 1);

  // E — Retour (LEGACY : boutons encore visibles sur d'anciens messages) réaffiche le menu principal
  console.log('\n[E] Retour (legacy) → message principal (Répondu/NRP/Autre…), rien changé');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_retour_${L1.id}`);
  const menuE = lastButtons();
  const idsE = btnIds(menuE);
  check('menu principal réaffiché pour L1', idsE.includes(`tunnel_repondu_${L1.id}`) && idsE.includes(`tunnel_nrp_${L1.id}`) && idsE.includes(`tunnel_autre_${L1.id}`));
  check('aucune écriture CRM sur Retour', writes.length === 0);
  const sE = await sessionStore.getSession(FROM);
  check('L1 toujours courant, rien avancé', sE.tunnel.ids[0] === L1.id && sE.tunnel.counts.perdu === undefined);
  check('statut L1 inchangé (NOUVEAU)', prospectStatut('p1') === 'NOUVEAU');

  // F — bouton de sous-menu périmé (lead plus courant) → aucune écriture, re-montre le courant
  console.log('\n[F] Sous-menu périmé (Perdu sur un lead non courant) → aucune écriture');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_perdu_${L2.id}`); // courant = L1, on clique L2 (périmé)
  check('aucune écriture CRM (bouton périmé)', writes.length === 0);
  check('statut L2 inchangé (NOUVEAU)', prospectStatut('p2') === 'NOUVEAU');
  check('message « périmé » envoyé', sent.texts.some((m) => /périmé/i.test(m.text)));
  const sF = await sessionStore.getSession(FROM);
  check('L1 toujours courant', sF.tunnel.ids[0] === L1.id);

  // G — Lien : message liste envoyé, aucune écriture, aucune avancée, sprint intact
  console.log('\n[G] Lien → liste des liens Snapss, sprint intact');
  await resetWorld();
  await tunnel.handleTunnelButton(FROM, `tunnel_lien_${L1.id}`);
  const listG = sent.lists[sent.lists.length - 1];
  check('message LISTE envoyé (interactive type list)', !!listG, JSON.stringify(sent.lists));
  check('bouton d\'ouverture « Choisir un lien »', listG && listG.buttonText === 'Choisir un lien');
  const rowsG = listG ? listG.sections.flatMap((s) => s.rows) : [];
  check('10 lignes au total (limite Meta)', rowsG.length === 10, rowsG.length);
  check('3 sections (Lite / Stripe / Promo)', listG && listG.sections.length === 3);
  check('aucune écriture CRM sur Lien', writes.length === 0);
  const sG = await sessionStore.getSession(FROM);
  check('aucune avancée (L1 toujours courant)', sG.tunnel.ids[0] === L1.id);
  check('compteurs intacts', (sG.tunnel.counts.perdu || 0) === 0 && (sG.tunnel.counts.passer || 0) === 0);
  check('état de session intact (idle)', sG.state === 'idle' || sG.state === undefined);
  // Lien après la fin du sprint (bouton d'un vieux message) → la liste part quand même.
  sent.lists.length = 0;
  await sessionStore.saveSession(FROM, { state: 'idle' });
  await tunnel.handleTunnelButton(FROM, `tunnel_lien_${L1.id}`);
  check('Lien marche aussi sans sprint actif (vieux message)', sent.lists.length === 1);

  // ------------------------------------------------------------- verdict
  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  trieur.stopSync();
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
