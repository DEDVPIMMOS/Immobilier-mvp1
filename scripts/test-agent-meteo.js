/**
 * scripts/test-agent-meteo.js — Outil `meteo` de l'agent (tâche 6A, 2026-07-27).
 * open-meteo mocké : AUCUN réseau. Vérifie l'appel construit, le JSON renvoyé au LLM,
 * le mapping des codes WMO et le repli propre en cas d'API down (jamais de température inventée).
 */

'use strict';

process.env.SNAPSS_CRM_BASE_URL = 'https://mock.snapss.local/api';
process.env.SNAPSS_CRM_API_KEY = 'MOCK_KEY';
setTimeout(() => { console.error('TIMEOUT'); process.exit(2); }, 30000).unref();

// Mocks require AVANT agent-tools (supabase + whatsapp jamais touchés par l'outil meteo,
// mais requis au chargement du module).
const inject = (path, exportsObj) => {
  const p = require.resolve(path);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
};
inject('../src/shared/supabase', { supabase: null });
inject('../src/modules/whatsapp/client', { sendTextMessage: async () => {} });
inject('../src/modules/whatsapp/flows', { getSession: async () => ({}) });
inject('../src/modules/whatsapp/session-store', { saveSession: async () => {} });

let fetchUrl = null;
let fetchResponse = { ok: true, status: 200, json: async () => ({ current_weather: { temperature: 21.4, weathercode: 61, windspeed: 18 } }) };
global.fetch = async (url) => { fetchUrl = String(url); return fetchResponse; };

const { TOOLS_SPEC, executeTool } = require('../src/modules/snapss/agent-tools');

let ko = 0;
const chk = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${!ok && detail !== undefined ? ` (${JSON.stringify(detail)})` : ''}`); };

(async () => {
  chk('outil meteo présent dans TOOLS_SPEC', TOOLS_SPEC.some((t) => t.function && t.function.name === 'meteo'));

  // Défaut Paris
  const r1 = await executeTool('meteo', {}, { from: 'test', closer: {} });
  chk('appel open-meteo avec coordonnées Paris par défaut', /latitude=48\.8566&longitude=2\.3522&current_weather=true/.test(fetchUrl), fetchUrl);
  const j1 = JSON.parse(r1.toLLM);
  chk('température transmise au LLM', j1.temperature_c === 21.4, j1);
  chk('code WMO 61 → pluie', j1.condition === 'pluie', j1.condition);
  chk('lieu par défaut Paris', j1.lieu === 'Paris');
  chk('non-terminal (le LLM compose la phrase)', r1.terminal === false);
  chk('consigne une-phrase incluse', /UNE phrase/.test(j1.consigne));

  // Coordonnées explicites
  await executeTool('meteo', { latitude: 50.85, longitude: 4.35, lieu: 'Bruxelles' }, { from: 'test', closer: {} });
  chk('coordonnées explicites relayées', /latitude=50\.85&longitude=4\.35/.test(fetchUrl), fetchUrl);

  // API down → repli propre, jamais de température inventée
  fetchResponse = { ok: false, status: 500, json: async () => ({}) };
  const r3 = await executeTool('meteo', {}, { from: 'test', closer: {} });
  chk('API down → message indisponible explicite', /indisponible/.test(r3.toLLM) && !/temperature_c/.test(r3.toLLM), r3.toLLM);

  // Réponse sans current_weather → même repli
  fetchResponse = { ok: true, status: 200, json: async () => ({}) };
  const r4 = await executeTool('meteo', {}, { from: 'test', closer: {} });
  chk('réponse malformée → repli propre', /indisponible/.test(r4.toLLM));

  if (ko) { console.error(`\n${ko} assertions KO`); process.exit(1); }
  console.log('\nOutil meteo : toutes les assertions passent.');
  process.exit(0);
})().catch((e) => { console.error('KO:', e); process.exit(1); });
