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
const { rdvEpoch, fmtRdvHeure, parisDayStr, parisHour } = require('./rdv-time');

const TICK_MS = 60 * 1000;
const REMINDER_MIN = Number(process.env.RDV_REMINDER_MIN) || 15;  // rappel H-15min (validé Arthur 2026-07-16 : 5 min trop court pour finir un appel et préparer la fiche)
const BRIEFING_HOUR = Number(process.env.RDV_BRIEFING_HOUR) || 8; // heure (Paris) du briefing matinal
const SOIR_HOUR = Number(process.env.RDV_BRIEFING_SOIR_HOUR) || 19; // heure (Paris) du briefing de la veille au soir
const SYNC_THROTTLE_MS = 8 * 60 * 1000;                           // ne re-synchronise pas un closer plus souvent que ça
const SELECT = 'id, snapss_id, nom_entreprise, nom_contact, statut, rdv_datetime, date_relance';

// État en mémoire (process unique) — réinitialisé au changement de jour Paris.
let _curDay = null;
const _reminded = new Set();       // clés "numero|leadId|jour" déjà rappelées
const _briefedDay = new Map();     // numero → jour déjà briefé (matin)
const _briefedSoirDay = new Map(); // numero → jour déjà briefé (veille au soir, RDV du lendemain)
const _lastSyncAt = new Map();     // numero → timestamp de la dernière resync

function rolloverIfNeeded(now) {
  const d = parisDayStr(now);
  if (d !== _curDay) { _curDay = d; _reminded.clear(); _briefedDay.clear(); _briefedSoirDay.clear(); _lastSyncAt.clear(); }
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

/**
 * RDV d'un JOUR (Paris) d'un closer, triés chronologiquement, à partir des lignes prospects déjà lues.
 * @param {string} [targetDay] - "YYYY-MM-DD" Paris ciblé (défaut : le jour de `now`) — permet le
 *   briefing de la veille au soir (RDV du LENDEMAIN) sans dupliquer la logique.
 */
function rdvsFromRows(rows, snap, now, targetDay) {
  const day = targetDay || parisDayStr(now);
  const leads = scopeToLive(rows, snap); // fail-closed : snapshot vide → []
  const out = [];
  for (const l of leads) {
    if (l.statut !== 'RDV_PRIS') continue;
    const e = rdvEpoch(l.rdv_datetime);
    if (!isNaN(e)) {
      if (parisDayStr(e) !== day) continue;
      out.push({ ...l, epoch: e, heure: fmtRdvHeure(l.rdv_datetime) });
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(l.date_relance || '')) && String(l.date_relance) === day) {
      // RDV "JOUR SEUL" (règle 0a : jour convenu SANS heure, jour stocké dans date_relance) :
      // apparaît au briefing comme "à caler". aCaler=true → JAMAIS de rappel H-15 (pas d'heure) ;
      // epoch = minuit de son jour, pour le TRI uniquement (rien d'inventé, rien d'affiché).
      out.push({ ...l, epoch: new Date(l.date_relance + 'T00:00:00Z').getTime(), heure: null, aCaler: true });
    }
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
      if (r.aCaler) return false; // RDV jour seul : pas d'heure → JAMAIS de rappel H-N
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
  // Même sortie anticipée que le briefing du soir : pas de lecture prospects si déjà briefés.
  if (closers.every((c) => _briefedDay.get(c.numero) === day)) return { closers: closers.length, sent: 0 };
  const rows = await fetchProspectRows(SELECT);
  let sent = 0;
  for (const closer of closers) {
    if (_briefedDay.get(closer.numero) === day) continue;
    const snap = await ensureSnapshot(closer, now);
    const rdvs = rdvsFromRows(rows, snap, now);
    _briefedDay.set(closer.numero, day); // briefé aujourd'hui (même si 0 RDV)
    if (!rdvs.length) continue;
    const lines = [`☀️ Tes RDV du jour (${rdvs.length}) :`, ...rdvs.map((r) => `• ${r.aCaler ? 'à caler aujourd\'hui avec' : (r.heure || '?')} ${rdvLabel(r)}`)];
    const ok = await sendTextMessage(closer.numero, lines.join('\n')).then(() => true, () => false);
    if (ok) sent++;
  }
  return { closers: closers.length, sent };
}

/**
 * Briefing de la VEILLE AU SOIR : à partir de SOIR_HOUR (19h Paris par défaut), une fois/jour/closer,
 * la liste des RDV du LENDEMAIN. Silencieux si 0 RDV demain (marqué briefé quand même — pas de
 * re-vérification toute la soirée). Désactivable via RDV_BRIEFING_SOIR=off.
 * @returns {Promise<{closers,sent}>}
 */
async function runRdvBriefingSoir(now = new Date()) {
  rolloverIfNeeded(now);
  if (parisHour(now) < SOIR_HOUR) return { closers: 0, sent: 0 };
  const day = parisDayStr(now);
  const closers = await listActiveClosers();
  if (!closers.length) return { closers: 0, sent: 0 };
  // Sortie anticipée : tout le monde déjà briefé ce soir → AUCUNE lecture prospects (sinon le
  // tick 60s relirait la table complète toute la soirée pour rien).
  if (closers.every((c) => _briefedSoirDay.get(c.numero) === day)) return { closers: closers.length, sent: 0 };
  // Jour de Paris du LENDEMAIN : epoch +24h suffit (on est déjà après 19h, on ne peut pas
  // retomber sur le même jour, même les jours de changement d'heure à 23/25h).
  const demain = parisDayStr(now.getTime() + 24 * 3600 * 1000);
  const rows = await fetchProspectRows(SELECT);
  let sent = 0;
  for (const closer of closers) {
    if (_briefedSoirDay.get(closer.numero) === day) continue;
    const snap = await ensureSnapshot(closer, now);
    const rdvs = rdvsFromRows(rows, snap, now, demain);
    _briefedSoirDay.set(closer.numero, day); // briefé ce soir (même si 0 RDV demain)
    if (!rdvs.length) continue;
    const lines = [`🌙 Demain, ${rdvs.length} RDV :`, ...rdvs.map((r) => `• ${r.aCaler ? 'à caler avec' : (r.heure || '?')} ${rdvLabel(r)}`)];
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
  // Briefing matinal : par défaut le briefing des RDV se déclenche à la SALUTATION
  // (« bonjour immos », cf. rdv-greeting.js), PAS à heure fixe — décision produit d'Arthur.
  // Le cron 8h reste disponible en option (RDV_BRIEFING_CRON=on) mais est OFF par défaut
  // pour éviter un double briefing (cron + salutation).
  const briefingCron = String(process.env.RDV_BRIEFING_CRON || 'off').toLowerCase() === 'on';
  // Briefing de la veille au soir (RDV du lendemain) : ON par défaut, RDV_BRIEFING_SOIR=off pour couper.
  const briefingSoir = String(process.env.RDV_BRIEFING_SOIR || 'on').toLowerCase() !== 'off';
  const tick = async () => {
    if (_running) return; // jamais deux passes en parallèle
    _running = true;
    try {
      const now = new Date();
      if (briefingCron) await runRdvBriefing(now);
      if (briefingSoir) await runRdvBriefingSoir(now);
      await runRdvReminders(now);
    } catch (e) { console.error('[rdv-cron] tick KO:', e.message); }
    finally { _running = false; }
  };
  _timer = setInterval(tick, TICK_MS);
  if (_timer.unref) _timer.unref(); // ne bloque pas la sortie du process
  console.log(`[rdv-cron] démarré — tick ${TICK_MS / 1000}s · rappel H-${REMINDER_MIN}min · briefing ${briefingCron ? `cron ${BRIEFING_HOUR}h Paris` : 'sur salutation (bonjour immos)'} · veille au soir ${briefingSoir ? `${SOIR_HOUR}h Paris` : 'off'}`);
}

function stopRdvCron() { if (_timer) { clearInterval(_timer); _timer = null; } }

module.exports = {
  startRdvCron, stopRdvCron, runRdvReminders, runRdvBriefing, runRdvBriefingSoir,
  // exposés pour tests
  rdvsFromRows, rdvLabel, _reset: () => { _curDay = null; _reminded.clear(); _briefedDay.clear(); _briefedSoirDay.clear(); _lastSyncAt.clear(); },
};
