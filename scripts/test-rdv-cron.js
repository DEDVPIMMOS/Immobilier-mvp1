/**
 * scripts/test-rdv-cron.js — Cron RDV : rappel H-5min (F1b) + briefing matinal (F1c) + rdv-time.
 *
 * On isole la LOGIQUE du cron (fenêtre H-5, dedup, skip si sprint actif, timing du briefing, tri,
 * format sans tiret long, fail-closed) en mockant la couche données/plomberie (briefing, sync,
 * client WhatsApp, session-store). closers réel (via _setClosersForTest), rdv-time réel.
 *
 * Lancer : node scripts/test-rdv-cron.js   (exit 0 = OK, 1 = échec)
 */

'use strict';

const ARTHUR = '33600000009';

// État contrôlé par les scénarios.
let ROWS = [];                 // lignes prospects (table partagée)
const SNAPSHOTS = {};          // numero → Set<snapss_id> (périmètre live) ou null
const SESSIONS = {};           // numero → session (pour détecter un sprint actif)
const sent = [];               // messages WhatsApp capturés

function injectCache(relPath, exportsObj) { const p = require.resolve(relPath); require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj }; }

injectCache('../src/shared/supabase', { supabase: null });
injectCache('../src/modules/snapss/briefing', {
  runSyncSafe: async (closer) => ({ ok: !!SNAPSHOTS[closer.numero], ids: SNAPSHOTS[closer.numero] || null, at: 1 }),
  fetchProspectRows: async () => ROWS,
  scopeToLive: (rows, snap) => (snap && snap.ids && snap.ids.size ? rows.filter((r) => r.snapss_id && snap.ids.has(r.snapss_id)) : []),
});
injectCache('../src/modules/snapss/sync', { getLiveSnapshot: (numero) => ({ ids: SNAPSHOTS[numero] || null, at: 1 }) });
injectCache('../src/modules/whatsapp/client', { sendTextMessage: async (to, text) => { sent.push({ to, text }); return { messages: [{ id: 'w' }] }; } });
injectCache('../src/modules/whatsapp/session-store', { getSession: async (numero) => SESSIONS[numero] || { state: 'idle' } });

const closers = require('../src/modules/snapss/closers');
const rdvTime = require('../src/modules/snapss/rdv-time');
const cron = require('../src/modules/snapss/rdv-cron');
closers._setClosersForTest(new Map([[ARTHUR, { snapss_api_key: 'KEY_ARTHUR', nom: 'Arthur' }]]));

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}`); } }

// Dates (UTC) — juillet = Paris CEST (+2h). Paris 08:xx = UTC 06:xx.
const D = (iso) => new Date(iso);
function rdvRow(id, snapss, ent, contact, rdv_datetime) { return { id, snapss_id: snapss, nom_entreprise: ent, nom_contact: contact, statut: 'RDV_PRIS', rdv_datetime }; }
function reset() { ROWS = []; for (const k of Object.keys(SNAPSHOTS)) delete SNAPSHOTS[k]; for (const k of Object.keys(SESSIONS)) delete SESSIONS[k]; sent.length = 0; cron._reset(); }
const noEmDash = () => sent.every((m) => !m.text.includes('—'));

async function main() {
  // 0 — rdv-time
  console.log('\n[0] rdv-time (UTC ISO + naïf Paris)');
  const utc = '2026-07-13T06:10:00.000Z';   // = Paris 08:10
  const naive = '2026-07-13T08:10';         // Paris 08:10 dicté
  check('UTC ISO et naïf Paris → même epoch', rdvTime.rdvEpoch(utc) === rdvTime.rdvEpoch(naive));
  check('fmtRdvHeure(UTC) = 8h10', rdvTime.fmtRdvHeure(utc) === '8h10');
  check('fmtRdvHeure(pile) = 8h', rdvTime.fmtRdvHeure('2026-07-13T08:00') === '8h');
  check('parisHour(06:05Z) = 8', rdvTime.parisHour(D('2026-07-13T06:05:00Z')) === 8);
  check('parisHour(05:30Z) = 7', rdvTime.parisHour(D('2026-07-13T05:30:00Z')) === 7);
  check('isSameParisDay vrai (même jour)', rdvTime.isSameParisDay(utc, D('2026-07-13T06:05:00Z')));
  check('isSameParisDay faux (lendemain)', !rdvTime.isSameParisDay('2026-07-14T06:10:00.000Z', D('2026-07-13T06:05:00Z')));
  check('rdvEpoch invalide → NaN', isNaN(rdvTime.rdvEpoch('pas une date')));

  // 1 — rappel H-5min, pas de sprint → envoi
  console.log('\n[1] Rappel : RDV dans 5 min, aucun sprint actif → message envoyé');
  reset();
  ROWS = [rdvRow('p1', 'snapRdv', 'Barbercheap', 'André Martin', '2026-07-13T06:10:00.000Z')];
  SNAPSHOTS[ARTHUR] = new Set(['snapRdv']);
  let r = await cron.runRdvReminders(D('2026-07-13T06:05:00Z'));
  check('1 message envoyé', r.sent === 1 && sent.length === 1);
  check('message = rappel avec nom + entreprise', /RDV dans 5 min avec André \(Barbercheap\)/.test(sent[0].text));
  check('envoyé au bon numéro', sent[0].to === ARTHUR);
  check('aucun tiret long', noEmDash());

  // 2 — dedup : deuxième passe → pas de re-envoi
  console.log('\n[2] Dedup : deuxième passe → aucun nouvel envoi');
  r = await cron.runRdvReminders(D('2026-07-13T06:05:30Z'));
  check('aucun nouvel envoi (déjà rappelé)', r.sent === 0 && sent.length === 1);

  // 3 — sprint actif → pas de rappel ; puis sprint terminé → rappel part
  console.log('\n[3] Sprint actif → pas de rappel ; sprint terminé → rappel');
  reset();
  ROWS = [rdvRow('p1', 'snapRdv', 'Barbercheap', 'André', '2026-07-13T06:10:00.000Z')];
  SNAPSHOTS[ARTHUR] = new Set(['snapRdv']);
  SESSIONS[ARTHUR] = { state: 'idle', tunnel: { ids: ['whatever'] } }; // sprint en cours
  r = await cron.runRdvReminders(D('2026-07-13T06:05:00Z'));
  check('candidat repéré mais non envoyé (sprint actif)', r.candidates === 1 && r.sent === 0 && sent.length === 0);
  delete SESSIONS[ARTHUR]; // le sprint se termine
  r = await cron.runRdvReminders(D('2026-07-13T06:06:00Z'));
  check('rappel envoyé après fin du sprint', r.sent === 1 && sent.length === 1);

  // 4 — hors fenêtre / passé / pas aujourd'hui → rien (fenêtre par défaut = H-15 depuis 2a4d827)
  console.log('\n[4] Hors fenêtre (>15min / passé / autre jour) → aucun rappel');
  reset();
  ROWS = [
    rdvRow('p2', 'snapA', 'A', 'a', '2026-07-13T06:45:00.000Z'), // dans 40 min (> fenêtre H-15)
    rdvRow('p3', 'snapB', 'B', 'b', '2026-07-13T06:00:00.000Z'), // passé (-5)
    rdvRow('p4', 'snapC', 'C', 'c', '2026-07-14T06:10:00.000Z'), // demain
  ];
  SNAPSHOTS[ARTHUR] = new Set(['snapA', 'snapB', 'snapC']);
  r = await cron.runRdvReminders(D('2026-07-13T06:05:00Z'));
  check('aucun candidat, aucun envoi', r.candidates === 0 && r.sent === 0);

  // 5 — fail-closed : snapshot vide → rien
  console.log('\n[5] Fail-closed : snapshot vide → aucun rappel');
  reset();
  ROWS = [rdvRow('p1', 'snapRdv', 'X', 'x', '2026-07-13T06:10:00.000Z')];
  SNAPSHOTS[ARTHUR] = null; // sync KO / périmètre inconnu
  r = await cron.runRdvReminders(D('2026-07-13T06:05:00Z'));
  check('aucun envoi (jamais les leads hors périmètre)', r.sent === 0 && sent.length === 0);

  // 6 — briefing avant l'heure → rien
  console.log('\n[6] Briefing avant 8h Paris → rien');
  reset();
  ROWS = [rdvRow('p1', 'snapRdv', 'X', 'x', '2026-07-13T12:30:00.000Z')];
  SNAPSHOTS[ARTHUR] = new Set(['snapRdv']);
  r = await cron.runRdvBriefing(D('2026-07-13T05:30:00Z')); // Paris 07:30
  check('pas de briefing avant 8h', r.sent === 0 && sent.length === 0);

  // 7 — briefing à 8h → RDV du jour triés, une fois/jour
  console.log('\n[7] Briefing 8h → RDV du jour triés chronologiquement, une seule fois');
  reset();
  ROWS = [
    rdvRow('p5', 'snapPM', 'Bistrot', 'Louis', '2026-07-13T12:30:00.000Z'), // Paris 14h30
    rdvRow('p6', 'snapAM', 'Barbercheap', 'André', '2026-07-13T06:10:00.000Z'), // Paris 8h10
  ];
  SNAPSHOTS[ARTHUR] = new Set(['snapPM', 'snapAM']);
  r = await cron.runRdvBriefing(D('2026-07-13T06:05:00Z')); // Paris 08:05
  check('1 briefing envoyé', r.sent === 1 && sent.length === 1);
  const b = sent[0].text;
  check('titre « Tes RDV du jour (2) »', /Tes RDV du jour \(2\)/.test(b));
  check('les deux RDV présents', /André \(Barbercheap\)/.test(b) && /Louis \(Bistrot\)/.test(b));
  check('triés chrono (8h10 avant 14h30)', b.indexOf('8h10') < b.indexOf('14h30'));
  check('aucun tiret long', noEmDash());
  const before = sent.length;
  r = await cron.runRdvBriefing(D('2026-07-13T09:00:00Z')); // plus tard le même jour
  check('pas de second briefing le même jour', sent.length === before);

  // 8 — briefing 0 RDV → aucun message mais jour marqué
  console.log('\n[8] Briefing 0 RDV → aucun message, mais jour marqué (pas de spam)');
  reset();
  ROWS = []; SNAPSHOTS[ARTHUR] = new Set(['snapX']);
  r = await cron.runRdvBriefing(D('2026-07-13T06:05:00Z'));
  check('aucun message si 0 RDV', r.sent === 0 && sent.length === 0);
  ROWS = [rdvRow('p9', 'snapX', 'Tardif', 't', '2026-07-13T15:00:00.000Z')]; // un RDV apparaît après
  r = await cron.runRdvBriefing(D('2026-07-13T07:00:00Z'));
  check('toujours pas de message (déjà briefé aujourd\'hui)', sent.length === 0);

  console.log(`\n${'='.repeat(52)}`);
  console.log(fail === 0 ? `✅ TOUT PASSE — ${pass} assertions` : `❌ ${fail} échec(s) sur ${pass + fail} assertions`);
  cron.stopRdvCron();
  process.exit(fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('CRASH test:', e); process.exit(1); });
