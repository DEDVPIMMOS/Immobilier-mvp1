/**
 * scripts/test-cr-libre.js — CR hors tunnel (« cr [lead] ») pendant un sprint actif (tâche 4).
 *
 * Vérifie : ciblage tolérant (nom+entreprise, typo, téléphone), vocal rattaché SANS matching,
 * CRM mis à jour (simulation), et surtout SPRINT INTACT (lead courant + compteur X/N inchangés).
 * Mocks : fetch, Supabase, client WhatsApp, pipeline (même harnais que test-tunnel-stop).
 *
 * Lancer : node scripts/test-cr-libre.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'ENVKEY_fallback';
process.env.SNAPSS_CRM_WRITE_MODE = 'off';

const CLOSER = { numero: '33600000001', apiKey: 'KEY_TEST', nom: 'Testeur' };
const FROM = CLOSER.numero;

// Leads API (snapshot + miroir prospects via syncLeads).
const API_LEADS = [
  { id: 'snap1', entreprise: 'Alpha Kebab', nom: 'Ali', telephone: '0611111111', statut: 'NRP_1', metier: 'autre', createdAt: '2026-07-01' },
  { id: 'snap2', entreprise: 'El Jawariya', nom: 'Ilias', telephone: '0622222222', statut: 'APPELER', metier: 'autre', createdAt: '2026-07-02' },
  { id: 'snap3', entreprise: 'Bravo Pizza', nom: 'Bruno', telephone: '0633333333', statut: 'NOUVEAU', metier: 'autre', createdAt: '2026-07-03' },
];

global.fetch = async (url, opts = {}) => {
  const u = new URL(url); const path = u.pathname.replace(/^.*\/api/, '');
  const method = (opts.method || 'GET').toUpperCase();
  const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => '' });
  if (method === 'GET' && path === '/leads') return ok(API_LEADS);
  if (method === 'GET' && /^\/leads\/[^/]+$/.test(path)) return ok({ lead: { frustrations: [] }, notes: [], deal: null });
  if (method !== 'GET' && (path.endsWith('/status') || path.endsWith('/note'))) return ok({ ok: true });
  return { ok: false, status: 404, json: async () => ({}), text: async () => 'nf' };
};

function makeSupabase() {
  const tables = { prospects: [], sessions_whatsapp: [], calls: [] };
  function from(table) {
    if (!tables[table]) tables[table] = [];
    const rows = tables[table];
    const st = { filters: [], notNull: [], isNull: [], upsert: null, onConflict: null, update: null, single: false, limitN: null };
    const matches = (r) => st.filters.every(([c, v]) => r[c] === v) && st.notNull.every((c) => r[c] != null) && st.isNull.every(([c, v]) => (v === null ? r[c] == null : r[c] === v));
    const exec = () => {
      if (st.upsert) { for (const nr of st.upsert) { const i = rows.findIndex((x) => x[st.onConflict] === nr[st.onConflict]); if (i >= 0) rows[i] = { ...rows[i], ...nr }; else rows.push({ ...nr }); } return Promise.resolve({ data: null, error: null }); }
      let out = rows.filter(matches);
      if (st.update) { out.forEach((r) => Object.assign(r, st.update)); return Promise.resolve({ data: out, error: null }); }
      if (st.single) return Promise.resolve({ data: out[0] || null, error: null });
      if (st.limitN != null) out = out.slice(0, st.limitN);
      return Promise.resolve({ data: out, error: null });
    };
    const api = { select() { return api; }, in() { return api; }, gte() { return api; }, order() { return api; }, range() { return api; },
      not(c) { st.notNull.push(c); return api; }, is(c, v) { st.isNull.push([c, v]); return api; },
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
  sendQuickReplyButtons: async (to, text) => { sent.texts.push({ to, text }); return { messages: [{ id: 'w' }] }; },
  downloadMedia: async () => Buffer.from('audio'), sendTypingIndicator: async () => {}, sendTemplate: async () => ({}),
});
// Pipeline mocké : le vocal « produit » un CR RDV_PRIS demain 14h ; la ligne calls existe en base.
const ANALYSIS = { statut_detecte: 'RDV_PRIS', rdv_datetime: '2026-07-22T14:00', date_relance: null, note_fondateurs: 'RDV demain 14h.', lead_evoque: 'Ilias El Jawariya' };
injectCache('../src/modules/calls/pipeline', {
  processCall: async () => {
    if (!mockSupabase._tables.calls.find((c) => c.id === 'call1')) mockSupabase._tables.calls.push({ id: 'call1', analysis: ANALYSIS });
    return { callId: 'call1', analysis: ANALYSIS, feedback: 'ok' };
  },
});
const sessionStore = require('../src/modules/whatsapp/session-store');
injectCache('../src/modules/whatsapp/flows', { getSession: sessionStore.getSession });

const closers = require('../src/modules/snapss/closers');
closers._setClosersForTest(new Map([[CLOSER.numero, { snapss_api_key: CLOSER.apiKey, nom: CLOSER.nom }]]));
const { syncLeads } = require('../src/modules/snapss/sync');
const { handleCrText, handleCrVocal } = require('../src/modules/snapss/cr-libre');
const { getSession } = require('../src/modules/whatsapp/flows');
const { saveSession } = require('../src/modules/whatsapp/session-store');

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}`); } }
const lastText = () => (sent.texts[sent.texts.length - 1] || {}).text || '';

(async () => {
  // Miroir + snapshot du closer (mêmes chemins que la prod), puis ids internes posés à la main.
  await syncLeads(CLOSER);
  mockSupabase._tables.prospects.forEach((p, i) => { p.id = `p${i + 1}`; });
  const jawariya = mockSupabase._tables.prospects.find((p) => p.nom_entreprise === 'El Jawariya');

  // Sprint actif : lead courant = Alpha (p1), compteur figé.
  console.log('[1] sprint actif, « cr ilias el jawariya » (nom+entreprise, en un seul texte)');
  let s = await getSession(FROM);
  s.state = 'idle';
  s.tunnel = { ids: ['p1', 'p3'], n: 2, counts: { repondu: 0, nrp: 1, passer: 0 }, reportes: [], premieresVues: ['p1'], started_at: Date.now() };
  s.tunnel_traites = ['px'];
  await saveSession(FROM, s);
  const tunnelAvant = JSON.stringify({ t: s.tunnel, tr: s.tunnel_traites });

  check('commande consommée', await handleCrText(FROM, 'cr ilias el jawariya') === true);
  s = await getSession(FROM);
  check('état armé sur le BON lead', s.state === 'attente_vocal_cr' && s.cr_lead && s.cr_lead.id === jawariya.id);
  check('message de ciblage (dicte ton vocal)', /CR pour .*Jawariya/i.test(lastText()) && /dicte ton vocal/i.test(lastText()));
  check('sprint INTACT après ciblage', JSON.stringify({ t: s.tunnel, tr: s.tunnel_traites }) === tunnelAvant);

  console.log('\n[2] vocal → CR rattaché SANS matching, CRM (simulation), sprint intact');
  check('vocal géré', await handleCrVocal({ from: FROM, id: 'wamid1', audio: { id: 'media1', mime_type: 'audio/ogg' } }, await getSession(FROM)) === true);
  s = await getSession(FROM);
  check('état retombé à idle, cr_lead purgé', s.state === 'idle' && !s.cr_lead);
  check('sprint INTACT après CR (lead courant p1, compteur 2, nrp 1)', JSON.stringify({ t: { ...s.tunnel, started_at: JSON.parse(tunnelAvant).t.started_at }, tr: s.tunnel_traites }) === tunnelAvant);
  const call = mockSupabase._tables.calls.find((c) => c.id === 'call1');
  check('call lié au BON lead (prospect_id)', call && call.prospect_id === jawariya.id);
  check('planning local écrit (rdv_datetime + dernier_appel_at)', jawariya.rdv_datetime === '2026-07-22T14:00' && !!jawariya.dernier_appel_at);
  const conf = sent.texts.map((t) => t.text).join('\n');
  check('confirmation : CR hors sprint + simulation + RDV extrait', /CR hors sprint/.test(conf) && /simulation/.test(conf) && /RDV noté/.test(conf));
  check('confirmation : sprint annoncé intact', /sprint en cours n'a pas bougé/.test(conf));

  console.log('\n[3] « cr » pendant une boucle en cours → guidé, jamais préempté');
  s = await getSession(FROM);
  s.state = 'tunnel_retouche_recap';
  s.tunnel_recap = { leadId: 'p1' };
  await saveSession(FROM, s);
  check('consommé avec message de guidage', await handleCrText(FROM, 'cr bruno bravo pizza') === true && /Termine d'abord/i.test(lastText()));
  s = await getSession(FROM);
  check('état de boucle inchangé', s.state === 'tunnel_retouche_recap');
  s.state = 'idle'; delete s.tunnel_recap; await saveSession(FROM, s);

  console.log('\n[4] ciblage par téléphone + inconnu + annuler');
  check('cr par téléphone → armé', await handleCrText(FROM, 'cr 06 33 33 33 33') === true && (await getSession(FROM)).state === 'attente_vocal_cr');
  check('bon lead (Bravo Pizza)', (await getSession(FROM)).cr_lead.label.includes('Bravo Pizza'));
  check('annuler → désarmé', await handleCrText(FROM, 'annuler') === true && (await getSession(FROM)).state === 'idle');
  check('cr introuvable → message clair', await handleCrText(FROM, 'cr zzz introuvable xyz') === true && /Aucun lead trouvé/.test(lastText()));
  check('texte non-cr → pas consommé', await handleCrText(FROM, 'bonjour immos') === false);

  console.log('\n====================================================');
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
