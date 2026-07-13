/**
 * snapss/rdv-cron.js — Jobs périodiques RDV (multi-closer, heure de Paris).
 *
 *  F1b — RAPPEL H-5min : si un RDV du jour approche (≤ RDV_REMINDER_MIN minutes) et qu'AUCUN sprint
 *        n'est en cours pour ce closer, on lui envoie « Tu as RDV dans N min avec … ». Une seule fois
 *        par RDV et par jour (dedup). Si un sprint tourne, pas de rappel (le RDV remonte déjà en tête
 *        du sprint via l'interruption du trieur) — re-vérifié au tick suivant.
 *  F1c — BRIEFING MATINAL : chaque jour à partir de RDV_BRIEFING_HOUR (8h Paris par défaut), un message
 *        récapitulant les RDV du jour (nom, entreprise, heure), triés chronologiquement. Une fois/jour/closer.
 *
 * ISOLÉ du code de Joachim : réutilise ses helpers de lecture/scoping (briefing.runSyncSafe /
 * fetchProspectRows / scopeToLive — déjà réutilisés par le trieur), sans les modifier. Fail-closed :
 * un closer sans snapshot live ne voit RIEN (jamais les leads d'un autre). Aucune écriture CRM ici.
 *
 * Planification : setInterval interne (process long Railway), même logique que la sync 20 min du trieur.
 * Messages WhatsApp SANS tiret long (—), conformément à la contrainte produit.
 */

'use strict';

const { listActiveClosers } = require('./closers');
const { runSyncSafe, fetchProspectRows, scopeToLive } = require('./briefing');
const { getLiveSnapshot } = require('./sync');
const { sendTextMessage } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/session-store');
const { rdvEpoch, isSameParisDay, fmtRdvHeure, parisDayStr, parisHour } = require('./rdv-time');

const TICK_MS = 60 * 1000;
const REMINDER_MIN = Number(process.env.RDV_REMINDER_MIN) || 5;   // fenêtre H-5min (minutes avant le RDV)
const BRIEFING_HOUR = Number(process.env.RDV_BRIEFING_HOUR) || 8; // heure (Paris) du briefing matinal
const SYNC_THROTTLE_MS = 8 * 60 * 1000;                           // ne re-synchronise pas un closer plus souvent que ça
const SELECT = 'id, snapss_id, nom_entreprise, nom_contact, statut, rdv_datetime';

// État en mémoire (process unique) — réinitialisé au changement de jour Paris.
let _curDay = null;
const _reminded = new Set();    // clés "numero|leadId|jour" déjà rappelées
const _briefedDay = new Map();  // numero → jour déjà briefé
const _lastSyncAt = new Map();  // numero → timestamp de la dernière resync

function rolloverIfNeeded(now) {
  const d = parisDayStr(now);
  if (d !== _curDay) { _curDay = d; _reminded.clear(); _briefedDay.clear(); _lastSyncAt.clear(); }
}

/** Snapshot "mes leads" d'un closer : resync throttlée (SA clé), sinon dernier snapshot en mémoire. */
async function ensureSnapshot(closer, now) {
  const last = _lastSyncAt.get(closer.numero) || 0;
  if (now.getTime() - last >= SYNC_THROTTLE_MS) {
    const snap = await runSyncSafe(closer);           // sync sous SA clé + snapshot d'IDs
    _lastSyncAt.set(closer.numero, now.getTime());
    return snap;
  }
  const s = getLiveSnapshot(closer.numero);           // pas de réseau : réutilise le dernier snapshot
  return { ok: !!(s.ids && s.ids.size), ids: s.ids, at: s.at };
}

/** RDV du JOUR (Paris) d'un closer, triés chronologiquement, à partir des lignes prospects déjà lues. */
function rdvsFromRows(rows, snap, now) {
  const leads = scopeToLive(rows, snap); // fail-closed : snapshot vide → []
  const out = [];
  for (const l of leads) {
    if (l.statut !== 'RDV_PRIS' || !l.rdv_datetime) continue;
    if (!isSameParisDay(l.rdv_datetime, now)) continue;
    const e = rdvEpoch(l.rdv_datetime);
    if (isNaN(e)) continue;
    out.push({ ...l, epoch: e, heure: fmtRdvHeure(l.rdv_datetime) });
  }
  return out.sort((a, b) => a.epoch - b.epoch);
}

/** "Prénom (Entreprise)" — sans tiret long. */
function rdvLabel(l) {
  const ent = l.nom_entreprise ? String(l.nom_entreprise).trim() : '';
  const contact = (l.nom_contact && l.nom_contact !== l.nom_entreprise) ? String(l.nom_contact).trim() : '';
  const prenom = contact ? contact.split(/\s+/)[0] : '';
  if (prenom && ent) return `${prenom} (${ent})`;
  return ent || prenom || 'un lead';
}

/** Un sprint est-il en cours pour ce numéro ? (session.tunnel avec des leads restants) */
async function hasActiveSprint(numero) {
  try {
    const s = await getSession(numero);
    return !!(s && s.tunnel && Array.isArray(s.tunnel.ids) && s.tunnel.ids.length);
  } catch { return false; }
}

/**
 * F1b — Rappels H-5min. Pour chaque closer actif : RDV du jour à ≤ REMINDER_MIN min et non passés →
 * si aucun sprint actif, envoie le rappel (une fois/RDV/jour). @returns {Promise<{closers,candidates,sent}>}
 */
async function runRdvReminders(now = new Date()) {
  rolloverIfNeeded(now);
  const closers = await listActiveClosers();
  if (!closers.length) return { closers: 0, candidates: 0, sent: 0 };
  const rows = await fetchProspectRows(SELECT);
  let candidates = 0, sent = 0;
  for (const closer of closers) {
    const snap = await ensureSnapshot(closer, now);
    const due = rdvsFromRows(rows, snap, now).filter((r) => {
      const m = (r.epoch - now.getTime()) / 60000;
      return m > 0 && m <= REMINDER_MIN;
    });
    if (!due.length) continue;
    const active = await hasActiveSprint(closer.numero); // sprint en cours → RDV déjà en tête, pas de rappel
    for (const r of due) {
      const key = `${closer.numero}|${r.id}|${parisDayStr(r.epoch)}`;
      if (_reminded.has(key)) continue;
      candidates++;
      if (active) continue; // pas marqué : si le sprint se termine avant le RDV, le rappel pourra partir
      const mins = Math.max(1, Math.round((r.epoch - now.getTime()) / 60000));
      const ok = await sendTextMessage(closer.numero, `Tu as RDV dans ${mins} min avec ${rdvLabel(r)}.`).then(() => true, () => false);
      _reminded.add(key);
      if (ok) sent++;
    }
  }
  return { closers: closers.length, candidates, sent };
}

/**
 * F1c — Briefing matinal. À partir de BRIEFING_HOUR (Paris), une fois/jour/closer : liste des RDV du
 * jour triés. Marque le jour comme briefé même sans RDV (évite de re-vérifier tout le jour, aucun
 * message envoyé si 0 RDV). @returns {Promise<{closers,sent}>}
 */
async function runRdvBriefing(now = new Date()) {
  rolloverIfNeeded(now);
  if (parisHour(now) < BRIEFING_HOUR) return { closers: 0, sent: 0 };
  const day = parisDayStr(now);
  const closers = await listActiveClosers();
  if (!closers.length) return { closers: 0, sent: 0 };
  const rows = await fetchProspectRows(SELECT);
  let sent = 0;
  for (const closer of closers) {
    if (_briefedDay.get(closer.numero) === day) continue;
    const snap = await ensureSnapshot(closer, now);
    const rdvs = rdvsFromRows(rows, snap, now);
    _briefedDay.set(closer.numero, day); // briefé aujourd'hui (même si 0 RDV)
    if (!rdvs.length) continue;
    const lines = [`☀️ Tes RDV du jour (${rdvs.length}) :`, ...rdvs.map((r) => `• ${r.heure || '?'} ${rdvLabel(r)}`)];
    const ok = await sendTextMessage(closer.numero, lines.join('\n')).then(() => true, () => false);
    if (ok) sent++;
  }
  return { closers: closers.length, sent };
}

// ------------------------------------------------------------------ scheduler
let _timer = null;
let _running = false;

/** Démarre le tick interne (60s). Idempotent. Désactivable via RDV_CRON=off. */
function startRdvCron() {
  if (String(process.env.RDV_CRON || 'on').toLowerCase() === 'off') { console.log('[rdv-cron] désactivé (RDV_CRON=off)'); return; }
  if (_timer) return;
  const tick = async () => {
    if (_running) return; // jamais deux passes en parallèle
    _running = true;
    try {
      const now = new Date();
      await runRdvBriefing(now);
      await runRdvReminders(now);
    } catch (e) { console.error('[rdv-cron] tick KO:', e.message); }
    finally { _running = false; }
  };
  _timer = setInterval(tick, TICK_MS);
  if (_timer.unref) _timer.unref(); // ne bloque pas la sortie du process
  console.log(`[rdv-cron] démarré — tick ${TICK_MS / 1000}s · rappel H-${REMINDER_MIN}min · briefing ${BRIEFING_HOUR}h Paris`);
}

function stopRdvCron() { if (_timer) { clearInterval(_timer); _timer = null; } }

module.exports = {
  startRdvCron, stopRdvCron, runRdvReminders, runRdvBriefing,
  // exposés pour tests
  rdvsFromRows, rdvLabel, _reset: () => { _curDay = null; _reminded.clear(); _briefedDay.clear(); _lastSyncAt.clear(); },
};
