/**
 * scripts/test-rdvat-crm.js — Écriture de rdvAt au CRM Snapss + briefing veille au soir.
 *
 * 1. rdvAtPourCrm (pur) : conversion heure de Paris → ISO UTC, refus des dates sans heure.
 * 2. rdvsFromRows avec jour cible (RDV du LENDEMAIN pour le briefing du soir) — mocké, sans réseau.
 * 3. --live : PATCH réel de rdvAt sur le LEAD DE TEST uniquement (CAFE RESTAURANT DU CENTRE),
 *    vérifie la persistance ET que le PATCH statut seul la préserve, puis remet null.
 */

'use strict';

require('dotenv').config();
const { rdvAtPourCrm } = require('../src/modules/snapss/crm-sync');
const { rdvsFromRows } = require('../src/modules/snapss/rdv-cron');

let ko = 0;
const check = (nom, ok, detail) => { if (!ok) ko++; console.log(`${ok ? 'OK ' : 'KO '} ${nom}${detail ? ` (${detail})` : ''}`); };

console.log('--- rdvAtPourCrm ---');
// 14h30 Paris en été (UTC+2) → 12:30 UTC
check('naïf Paris été → UTC', rdvAtPourCrm('RDV_PRIS', '2026-07-20T14:30') === '2026-07-20T12:30:00.000Z', rdvAtPourCrm('RDV_PRIS', '2026-07-20T14:30'));
// 14h30 Paris en hiver (UTC+1) → 13:30 UTC
check('naïf Paris hiver → UTC', rdvAtPourCrm('RDV_PRIS', '2026-12-20T14:30') === '2026-12-20T13:30:00.000Z', rdvAtPourCrm('RDV_PRIS', '2026-12-20T14:30'));
// Déjà tz-aware → normalisé tel quel
check('déjà UTC → inchangé', rdvAtPourCrm('RDV_PRIS', '2026-07-20T12:30:00.000Z') === '2026-07-20T12:30:00.000Z');
// Date SANS heure → null (jamais de T00:00 inventé)
check('date sans heure → null', rdvAtPourCrm('RDV_PRIS', '2026-07-20') === null);
check('vide → null', rdvAtPourCrm('RDV_PRIS', null) === null);
check('statut ≠ RDV_PRIS → null', rdvAtPourCrm('NRP_1', '2026-07-20T14:30') === null);
check('illisible → null', rdvAtPourCrm('RDV_PRIS', 'mercredi 15h') === null);

console.log('\n--- rdvsFromRows (jour cible = lendemain) ---');
const rows = [
  { id: 'a', snapss_id: 'a', nom_entreprise: 'Demain 9h', statut: 'RDV_PRIS', rdv_datetime: '2026-07-16T09:00' },
  { id: 'b', snapss_id: 'b', nom_entreprise: 'Aujourdhui 15h', statut: 'RDV_PRIS', rdv_datetime: '2026-07-15T15:00' },
  { id: 'c', snapss_id: 'c', nom_entreprise: 'Demain 8h (UTC)', statut: 'RDV_PRIS', rdv_datetime: '2026-07-16T06:00:00.000Z' },
  { id: 'd', snapss_id: 'd', nom_entreprise: 'Pas RDV', statut: 'APPELER', rdv_datetime: '2026-07-16T10:00' },
  { id: 'e', snapss_id: 'e', nom_entreprise: 'Sans heure', statut: 'RDV_PRIS', rdv_datetime: null },
];
const snap = { ids: new Set(['a', 'b', 'c', 'd', 'e']) };
const now = new Date('2026-07-15T18:00:00Z');
const auj = rdvsFromRows(rows, snap, now);
const dem = rdvsFromRows(rows, snap, now, '2026-07-16');
check('aujourd\'hui = 1 RDV', auj.length === 1 && auj[0].id === 'b');
check('demain = 2 RDV triés', dem.length === 2 && dem[0].id === 'c' && dem[1].id === 'a', dem.map((r) => `${r.nom_entreprise}@${r.heure}`).join(', '));
check('fail-closed snapshot vide', rdvsFromRows(rows, { ids: null }, now, '2026-07-16').length === 0);

// RDV "JOUR SEUL" (règle 0a) : jour dans date_relance, pas d'heure → au briefing en "à caler",
// jamais dans les rappels H-N (aCaler=true), trié avant les horodatés du jour.
const rowsJour = [
  { id: 'j1', snapss_id: 'j1', nom_entreprise: 'Jour Seul', statut: 'RDV_PRIS', rdv_datetime: null, date_relance: '2026-07-15' },
  { id: 'j2', snapss_id: 'j2', nom_entreprise: 'Horodaté', statut: 'RDV_PRIS', rdv_datetime: '2026-07-15T15:00', date_relance: null },
  { id: 'j3', snapss_id: 'j3', nom_entreprise: 'Jour Seul Demain', statut: 'RDV_PRIS', rdv_datetime: null, date_relance: '2026-07-16' },
];
const snapJ = { ids: new Set(['j1', 'j2', 'j3']) };
const brief = rdvsFromRows(rowsJour, snapJ, now);
check('jour seul au briefing du jour, marqué à caler', brief.length === 2 && brief[0].id === 'j1' && brief[0].aCaler === true && brief[0].heure === null);
check('jour seul de demain absent du briefing du jour', !brief.some((r) => r.id === 'j3'));
check('horodaté du jour toujours présent avec son heure', brief[1].id === 'j2' && brief[1].heure === '15h');

if (ko) { console.error(`\n${ko} cas KO`); process.exit(1); }
console.log('\nCas unitaires OK.');

// --- LIVE : lead de test uniquement ---
if (process.argv.includes('--live')) {
  const { patchLeadStatus, snapssGet } = require('../src/modules/snapss/client');
  const TEST_ID = '469e8496-26a5-4355-86ee-f8c09eb1c419'; // CAFE RESTAURANT DU CENTRE (lead de test)
  (async () => {
    const before = await snapssGet(`/leads/${TEST_ID}`);
    const statut = before.lead.statut;
    console.log(`\n--- LIVE sur lead de test (statut ${statut}, rdvAt ${before.lead.rdvAt}) ---`);
    const iso = rdvAtPourCrm('RDV_PRIS', '2026-07-16T17:00'); // 17h Paris → 15:00Z
    let r = await patchLeadStatus(TEST_ID, statut, null, iso);
    check('PATCH statut+rdvAt accepté', r.ok, `status ${r.status}`);
    let d = await snapssGet(`/leads/${TEST_ID}`);
    check('rdvAt persisté', d.lead.rdvAt === iso, d.lead.rdvAt);
    r = await patchLeadStatus(TEST_ID, statut, null); // sans rdvAt → doit préserver
    d = await snapssGet(`/leads/${TEST_ID}`);
    check('PATCH sans rdvAt préserve', d.lead.rdvAt === iso, d.lead.rdvAt);
    // nettoyage : remet null (le lead de test n'a pas de RDV réel)
    const { snapssGet: _g } = require('../src/modules/snapss/client');
    const fetchRaw = await fetch((process.env.SNAPSS_CRM_BASE_URL || '').replace(/\/+$/, '') + `/leads/${TEST_ID}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${process.env.SNAPSS_CRM_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ statut, rdvAt: null }),
    });
    d = await snapssGet(`/leads/${TEST_ID}`);
    check('nettoyage rdvAt → null', fetchRaw.ok && d.lead.rdvAt === null, d.lead.rdvAt);
    if (ko) process.exit(1);
    console.log('\nLIVE OK (lead de test restauré).');
  })().catch((e) => { console.error('FATAL', e); process.exit(1); });
}
