/**
 * scripts/test-rdv-datetime-t5.js — RDV compris ⇒ rdv_datetime ÉCRIT en base (tâche 5, 2026-07-27).
 *
 * Bug corrigé : l'heure du RDV finissait dans la note CRM mais prospects.rdv_datetime restait
 * NULL sur le chemin AGENT (mettre_a_jour_crm ignorait le champ). Le chemin CR vocal écrivait
 * déjà via applyLocalScheduling — verrouillé ici aussi.
 * Tout est mocké (supabase, WhatsApp, CRM) : AUCUNE écriture réelle.
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'MOCK_KEY';
process.env.SNAPSS_CRM_WRITE_MODE = 'on'; // écritures sur MOCKS uniquement

setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 30000).unref();

// --- Mock Supabase (tables prospects + calls) ---
const tables = { prospects: [], calls: [] };
const mockSupabase = {
  from(name) {
    const rows = tables[name] || [];
    const st = { op: 'select', update: null, filters: [] };
    const run = () => {
      const matched = rows.filter((r) => st.filters.every(([c, v]) => r[c] === v));
      if (st.op === 'update') matched.forEach((r) => Object.assign(r, st.update));
      return matched.map((r) => ({ ...r }));
    };
    const api = {
      select() { return api; },
      update(p) { st.op = 'update'; st.update = p; return api; },
      eq(c, v) { st.filters.push([c, v]); return api; },
      not() { return api; },
      order() { return api; },
      limit() { return api; },
      maybeSingle() { return Promise.resolve({ data: run()[0] || null, error: null }); },
      then(res, rej) { Promise.resolve({ data: run(), error: null }).then(res, rej); },
    };
    return api;
  },
};
const inject = (path, exportsObj) => {
  const p = require.resolve(path);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
};
inject('../src/shared/supabase', { supabase: mockSupabase });

// --- Mock WhatsApp (client + session) ---
const sent = [];
let session = { state: 'idle' };
inject('../src/modules/whatsapp/client', { sendTextMessage: async (to, txt) => { sent.push(txt); } });
inject('../src/modules/whatsapp/flows', { getSession: async () => session });
inject('../src/modules/whatsapp/session-store', { saveSession: async () => {} });

// --- Mock CRM (PATCH/POST capturés) ---
const crmCalls = [];
global.fetch = async (url, opts = {}) => {
  crmCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
  return { ok: true, status: 200, json: async () => ({}) };
};

const { validateAnalysis } = require('../src/modules/calls/analyze');
const { applyLocalScheduling, writeStatut } = require('../src/modules/snapss/crm-sync');
const { executeTool, executerEcritureCrm } = require('../src/modules/snapss/agent-tools');

let ko = 0;
const chk = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ''}`); };

const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const prospect = () => tables.prospects[0];

(async () => {
  // 1. validateAnalysis (le LLM sort déjà rdv_datetime — on verrouille la validation)
  console.log('--- 1. validateAnalysis : rdv_datetime du CR "rdv mercredi à 15h" ---');
  const { analysis } = validateAnalysis({ statut_detecte: 'RDV_PRIS', rdv_datetime: '2026-07-29T15:00', note_fondateurs: 'RDV mercredi 15h.', resume_factuel: 'RDV calé.' });
  chk('rdv_datetime conservé par la validation', analysis.rdv_datetime === '2026-07-29T15:00');
  const { analysis: bad } = validateAnalysis({ statut_detecte: 'RDV_PRIS', rdv_datetime: 'mercredi 15h' });
  chk('rdv_datetime illisible → null (jamais de fausse date)', bad.rdv_datetime === null);

  // 2. Chemin CR vocal : applyLocalScheduling écrit prospects.rdv_datetime
  console.log('\n--- 2. CR vocal (mocké) : "j\'ai rdv avec machin mercredi à 15h" ---');
  tables.prospects = [{ id: UUID, snapss_id: 'snap-t5', nom_entreprise: 'Machin Barber', statut: 'APPELER', rdv_datetime: null, date_relance: '2026-07-20', dernier_appel_at: null }];
  tables.calls = [{ id: 'call-t5', analysis: { statut_detecte: 'RDV_PRIS', rdv_datetime: '2026-07-29T15:00', date_relance: null } }];
  const sched = await applyLocalScheduling('call-t5', UUID);
  chk('applyLocalScheduling ok', sched.ok === true);
  chk('prospects.rdv_datetime écrit avec la bonne date+heure', prospect().rdv_datetime === '2026-07-29T15:00', prospect().rdv_datetime);
  chk('dernier_appel_at posé', !!prospect().dernier_appel_at);
  chk('date_relance consommée (appel abouti)', prospect().date_relance === null);

  // 3. Chemin AGENT : mettre_a_jour_crm avec rdv_datetime → proposition armée
  console.log('\n--- 3. Agent : mettre_a_jour_crm { statut: RDV_PRIS, rdv_datetime } ---');
  tables.prospects = [{ id: UUID, snapss_id: 'snap-t5', nom_entreprise: 'Machin Barber', statut: 'APPELER', rdv_datetime: null, date_relance: null, dernier_appel_at: null }];
  session = { state: 'idle' };
  sent.length = 0;
  const r1 = await executeTool('mettre_a_jour_crm', { lead_id: UUID, statut: 'RDV_PRIS', rdv_datetime: '2026-07-29T15:00' }, { from: '336000', closer: { apiKey: 'k' } });
  chk('outil terminal (message de confirmation envoyé)', r1.terminal === true);
  chk('proposition armée avec rdv_datetime', session.agent_pending_crm && session.agent_pending_crm.rdv_datetime === '2026-07-29T15:00', session.agent_pending_crm);
  chk('message de confirmation mentionne le RDV', sent.length === 1 && /RDV/.test(sent[0]), sent[0]);
  chk('AUCUNE écriture avant le « oui »', prospect().rdv_datetime === null && prospect().statut === 'APPELER');

  // 4. Garde-fous de format
  console.log('\n--- 4. Garde-fous ---');
  const r2 = await executeTool('mettre_a_jour_crm', { lead_id: UUID, statut: 'RDV_PRIS', rdv_datetime: 'mercredi 15h' }, { from: '336000', closer: {} });
  chk('format invalide → refus explicite, rien d\'armé', !r2.terminal && /invalide/.test(r2.toLLM || ''));
  const r3 = await executeTool('mettre_a_jour_crm', { lead_id: UUID, statut: 'NRP_1', rdv_datetime: '2026-07-29T15:00' }, { from: '336000', closer: {} });
  chk('rdv_datetime sans RDV_PRIS → refus', !r3.terminal && /RDV_PRIS/.test(r3.toLLM || ''));

  // 5. Confirmation « oui » → écriture locale + rdvAt poussé au CRM (UTC)
  console.log('\n--- 5. Écriture confirmée (WRITE_MODE=on, mocks) ---');
  crmCalls.length = 0;
  const pending = { prospect_id: UUID, snapss_id: 'snap-t5', label: 'Machin Barber', statut: 'RDV_PRIS', note: null, rdv_datetime: '2026-07-29T15:00' };
  const line = await executerEcritureCrm(pending, { apiKey: 'k' });
  chk('prospects.rdv_datetime écrit', prospect().rdv_datetime === '2026-07-29T15:00', prospect());
  chk('statut écrit', prospect().statut === 'RDV_PRIS');
  const patch = crmCalls.find((c) => c.method === 'PATCH' && /\/status$/.test(c.url));
  chk('PATCH CRM avec rdvAt en VRAI UTC (15h Paris été → 13:00Z)', patch && patch.body.rdvAt === '2026-07-29T13:00:00.000Z', patch && patch.body);
  chk('compte-rendu closer mentionne le RDV', /RDV/.test(line), line);

  // 6. writeStatut sans rdv (bouton NRP tunnel) : comportement historique intact
  console.log('\n--- 6. Non-régression writeStatut (NRP sans rdv) ---');
  crmCalls.length = 0;
  tables.prospects = [{ id: UUID, snapss_id: 'snap-t5', nom_entreprise: 'Machin Barber', statut: 'APPELER', rdv_datetime: '2026-07-29T15:00', date_relance: null, dernier_appel_at: null }];
  const w = await writeStatut(UUID, 'NRP_1', { apiKey: 'k' });
  chk('statut NRP_1 écrit', w.ok && prospect().statut === 'NRP_1');
  chk('rdv_datetime existant PAS touché', prospect().rdv_datetime === '2026-07-29T15:00');
  const patch2 = crmCalls.find((c) => c.method === 'PATCH');
  chk('PATCH sans clé rdvAt (jamais de faux rdvAt)', patch2 && !('rdvAt' in patch2.body), patch2 && patch2.body);

  if (ko) { console.error(`\n${ko} assertions KO`); process.exit(1); }
  console.log('\nrdv_datetime (tâche 5) : toutes les assertions passent.');
  process.exit(0);
})().catch((e) => { console.error('KO:', e); process.exit(1); });
