/**
 * scripts/test-sync-hors-immos.js — Appels faits HORS ImmOS comptés par la sync (2026-07-27).
 *
 * Bug corrigé : Arthur appelle un lead directement (sans sprint) et change le statut dans le
 * CRM Snapss → ImmOS ne voyait pas d'appel (dernier_appel_at jamais posé) et re-proposait le
 * lead dans le sprint. Fix (sync.js) : un statut qui a changé côté Snapss sans écriture ImmOS
 * récente → dernier_appel_at = heure de la sync → exclu du sprint le reste de la journée.
 * Supabase + fetch mockés : AUCUNE écriture réelle.
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'MOCK_KEY';

// --- Mock Supabase en mémoire : select/in/not/gte, update/in/or, upsert(onConflict snapss_id).
const mockRows = []; // table prospects
const mockSupabase = {
  from() {
    const st = { op: 'select', update: null, upsertRows: null, filters: [] };
    const api = {
      select() { return api; },
      update(p) { st.op = 'update'; st.update = p; return api; },
      upsert(rows) { st.op = 'upsert'; st.upsertRows = rows; return api; },
      in(c, vals) { st.filters.push((r) => vals.includes(r[c])); return api; },
      eq(c, v) { st.filters.push((r) => r[c] === v); return api; },
      not(c, op, v) { if (op === 'is' && v === null) st.filters.push((r) => r[c] != null); return api; },
      gte(c, v) { st.filters.push((r) => r[c] != null && String(r[c]) >= v); return api; },
      or(expr) {
        // Supporte "col.is.null,col.lt.VALEUR" (la forme émise par sync.js).
        const parts = expr.split(',');
        st.filters.push((r) => parts.some((p) => {
          const m = p.match(/^(\w+)\.(is|lt)\.(.*)$/);
          if (!m) return false;
          const val = r[m[1]] === undefined ? null : r[m[1]];
          if (m[2] === 'is') return m[3] === 'null' && val === null;
          return val !== null && String(val) < m[3]; // lt
        }));
        return api;
      },
      then(res, rej) {
        let out = [];
        if (st.op === 'upsert') {
          for (const row of st.upsertRows) {
            const i = mockRows.findIndex((r) => r.snapss_id === row.snapss_id);
            if (i >= 0) Object.assign(mockRows[i], row); else mockRows.push({ ...row });
          }
        } else {
          const matched = mockRows.filter((r) => st.filters.every((f) => f(r)));
          if (st.op === 'update') matched.forEach((r) => Object.assign(r, st.update));
          out = matched.map((r) => ({ ...r }));
        }
        Promise.resolve({ data: out, error: null }).then(res, rej);
      },
    };
    return api;
  },
};
const supabasePath = require.resolve('../src/shared/supabase');
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: { supabase: mockSupabase } };

// --- Mock API Snapss : GET /leads renvoie l'état "côté CRM".
let crmLeads = [];
global.fetch = async () => ({ ok: true, status: 200, json: async () => crmLeads });

const { syncLeads } = require('../src/modules/snapss/sync');
const { trierFile } = require('../src/modules/snapss/trieur');

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();
const H2 = 2 * 60 * 60 * 1000, MIN10 = 10 * 60 * 1000;

// État LOCAL (prospects) avant la sync. Tous restaurant pour que la fenêtre soit ouverte à 15h Paris.
const mkLocal = (snapss_id, statut, dernier_appel_at = null, extra = {}) => ({
  id: 'uuid-' + snapss_id, snapss_id, nom_entreprise: snapss_id, statut, dernier_appel_at,
  metier: 'restaurant', created_at: '2026-06-01', date_relance: null, rdv_datetime: null, ...extra,
});
// État CRM (ce que renvoie GET /leads).
const mkCrm = (id, statut) => ({ id, entreprise: id, statut, metier: 'restaurant' });

mockRows.push(
  // A. Arthur a appelé à la main : NOUVEAU → NRP_1 côté Snapss, jamais d'écriture ImmOS.
  mkLocal('lead-A', 'NOUVEAU', null),
  // B. ImmOS vient d'écrire (10 min) : local NRP_1 + dernier_appel_at, CRM pas encore propagé (APPELER).
  mkLocal('lead-B', 'NRP_1', iso(MIN10)),
  // C. Rien n'a bougé (APPELER des deux côtés, jamais appelé) → pas touché.
  mkLocal('lead-C', 'APPELER', null),
  // D. ImmOS a appelé ce matin (2 h, local == CRM depuis), puis Arthur a passé RDV_PRIS à la main.
  mkLocal('lead-D', 'APPELER', iso(H2)),
  // F. Arthur a passé le lead PERDU directement dans Snapss.
  mkLocal('lead-F', 'NRP_2', null),
);
crmLeads = [
  mkCrm('lead-A', 'NRP_1'),     // changement externe → horodaté
  mkCrm('lead-B', 'APPELER'),   // propagation en retard, lead protégé → intact
  mkCrm('lead-C', 'APPELER'),   // aucun changement → pas horodaté
  mkCrm('lead-D', 'RDV_PRIS'),  // changement externe (écriture ImmOS vieille de 2 h) → horodaté
  mkCrm('lead-E', 'NOUVEAU'),   // E. nouveau lead inconnu en base → inséré, pas horodaté
  mkCrm('lead-F', 'PERDU'),     // changement externe → horodaté + exclu par statut
];

const row = (id) => mockRows.find((r) => r.snapss_id === id);
let ko = 0;
const chk = (nom, ok) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}`); };

(async () => {
  const res = await syncLeads();
  console.log('syncLeads →', JSON.stringify(res), '\n');

  chk('A. statut externe NOUVEAU → NRP_1 appliqué', row('lead-A').statut === 'NRP_1');
  chk('A. dernier_appel_at horodaté à la sync', row('lead-A').dernier_appel_at !== null
    && new Date(row('lead-A').dernier_appel_at).getTime() >= now);
  chk('B. lead protégé (écriture ImmOS < 30 min) : statut local conservé', row('lead-B').statut === 'NRP_1');
  chk('B. dernier_appel_at ImmOS PAS écrasé', row('lead-B').dernier_appel_at === iso(MIN10));
  chk('C. statut inchangé → PAS horodaté', row('lead-C').dernier_appel_at === null);
  chk('D. changement externe malgré un vieil appel ImmOS → re-horodaté',
    new Date(row('lead-D').dernier_appel_at).getTime() >= now);
  chk('E. nouveau lead inséré sans horodatage', row('lead-E') && row('lead-E').dernier_appel_at == null);
  chk('F. statut PERDU appliqué', row('lead-F').statut === 'PERDU');
  chk('compteur hors_immos = 3 (A, D, F)', res.hors_immos === 3);

  // Sprint : mardi 15h Paris (fenêtre restaurant 14h-18h ouverte). Le lead A (appelé aujourd'hui
  // via l'horodatage sync) et le lead F (PERDU) ne doivent PLUS sortir ; C (jamais appelé) sort.
  const file = trierFile(mockRows, new Date());
  const ids = file.map((l) => l.snapss_id);
  chk('sprint : lead-A (appel hors ImmOS aujourd\'hui) EXCLU', !ids.includes('lead-A'));
  chk('sprint : lead-F (PERDU) EXCLU définitivement', !ids.includes('lead-F'));
  chk('sprint : lead-C (jamais appelé, statut stable) toujours présent',
    ids.includes('lead-C') || (() => {
      // Fenêtre restaurant fermée à l'heure du run → on vérifie hors fenêtre (test stable à toute heure).
      const forced = trierFile(mockRows, new Date(), { ignorerFenetre: true }).map((l) => l.snapss_id);
      return forced.includes('lead-C') && !forced.includes('lead-A') && !forced.includes('lead-F');
    })());

  // Idempotence : une 2e sync sans nouveau changement ne doit RIEN re-horodater.
  const avant = { A: row('lead-A').dernier_appel_at, D: row('lead-D').dernier_appel_at };
  const res2 = await syncLeads();
  chk('2e sync : aucun nouveau hors-ImmOS (statuts désormais alignés)', res2.hors_immos === 0);
  chk('2e sync : horodatages A/D inchangés',
    row('lead-A').dernier_appel_at === avant.A && row('lead-D').dernier_appel_at === avant.D);

  if (ko) { console.error(`\n${ko} assertions KO`); process.exit(1); }
  console.log('\nAppels hors ImmOS : toutes les assertions passent.');
  process.exit(0);
})().catch((e) => { console.error('KO:', e); process.exit(1); });
