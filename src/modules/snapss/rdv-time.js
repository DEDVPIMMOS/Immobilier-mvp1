/**
 * snapss/rdv-time.js — Interprétation de `prospects.rdv_datetime` (heure d'un RDV).
 *
 * DEUX FORMATS coexistent dans la colonne :
 *  - UTC ISO tz-aware, ex. "2026-07-20T14:30:00.000Z" (vient de l'API `rdvAt` via sync.mapLead) ;
 *  - naïf "heure de Paris" sans fuseau, ex. "2026-07-20T14:30" (dicté par Arthur au vocal).
 * On les convertit tous deux en epoch ABSOLU pour comparer proprement à `now` (le serveur tourne
 * en UTC sur Railway → jamais de comparaison de chaînes naïves). Source unique, partagée par le
 * message de sprint (heure sur la carte) et le cron RDV (rappel H-5min + briefing matinal).
 */

'use strict';

const PARIS_TZ = 'Europe/Paris';
const NAIVE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/; // "YYYY-MM-DDTHH:MM"

/** Décalage Paris↔UTC (ms) à l'instant `epoch` (gère l'heure d'été/hiver). */
function parisOffsetMs(epoch) {
  const wall = new Intl.DateTimeFormat('sv-SE', {
    timeZone: PARIS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(epoch)).replace(' ', 'T');
  return new Date(wall + 'Z').getTime() - epoch;
}

/** Epoch (ms) d'une heure murale de Paris "YYYY-MM-DDTHH:MM" (naïve, sans fuseau). */
function parisWallToEpoch(naive) {
  const guess = new Date(naive + ':00Z').getTime(); // naïf interprété comme UTC
  if (isNaN(guess)) return NaN;
  return guess - parisOffsetMs(guess); // retire le décalage Paris → epoch absolu
}

/**
 * Epoch absolu (ms) d'une valeur `rdv_datetime`. Gère UTC-ISO (Z/offset) ET naïf Paris.
 * @returns {number} epoch ms, ou NaN si invalide.
 */
function rdvEpoch(s) {
  if (typeof s !== 'string' || !s.trim()) return NaN;
  const str = s.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(str)) { const t = new Date(str).getTime(); return isNaN(t) ? NaN : t; }
  const naive = str.slice(0, 16);
  if (!NAIVE_RE.test(naive)) return NaN;
  return parisWallToEpoch(naive);
}

/** Minutes (réel, signé) entre `now` et le RDV. >0 = à venir, <0 = passé. NaN si invalide. */
function minutesUntil(rdvDatetime, now) {
  const e = rdvEpoch(rdvDatetime);
  if (isNaN(e)) return NaN;
  return (e - now.getTime()) / 60000;
}

/** "YYYY-MM-DD" (jour de Paris) d'un epoch ou d'une Date. */
function parisDayStr(epochOrDate) {
  const d = epochOrDate instanceof Date ? epochOrDate : new Date(epochOrDate);
  if (isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: PARIS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Le RDV tombe-t-il le même jour (Paris) que `now` ? */
function isSameParisDay(rdvDatetime, now) {
  const e = rdvEpoch(rdvDatetime);
  if (isNaN(e)) return false;
  return parisDayStr(e) === parisDayStr(now);
}

/** Minutes depuis minuit (heure de Paris) d'une Date. */
function parisMinutesOfDay(date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: PARIS_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
  const h = parseInt((parts.find((p) => p.type === 'hour') || {}).value, 10) % 24;
  const m = parseInt((parts.find((p) => p.type === 'minute') || {}).value, 10);
  return h * 60 + m;
}

/** Heure de Paris (0-23) d'une Date. */
function parisHour(date) { return Math.floor(parisMinutesOfDay(date) / 60); }

/** Heure de Paris affichable "14h30" / "9h", ou null si invalide. */
function fmtRdvHeure(rdvDatetime) {
  const e = rdvEpoch(rdvDatetime);
  if (isNaN(e)) return null;
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(e));
  const h = parseInt((parts.find((p) => p.type === 'hour') || {}).value, 10);
  const m = (parts.find((p) => p.type === 'minute') || {}).value;
  return m === '00' ? `${h}h` : `${h}h${m}`;
}

/**
 * Heure de RDV avec le JOUR quand ce n'est pas aujourd'hui (heure de Paris) — pour la carte de
 * sprint : "10h23" (aujourd'hui) · "demain 10h23" · "22/07 10h23" (plus loin) ·
 * "du 17/07 13h (en retard)" (jour passé, RDV épinglé jamais traité). null si invalide.
 */
function fmtRdvJourHeure(rdvDatetime, now = new Date()) {
  const e = rdvEpoch(rdvDatetime);
  if (isNaN(e)) return null;
  const h = fmtRdvHeure(rdvDatetime);
  const day = parisDayStr(e);
  const today = parisDayStr(now);
  if (day === today) return h;
  const jm = `${day.slice(8, 10)}/${day.slice(5, 7)}`;
  if (day < today) return `du ${jm} ${h} (en retard)`;
  if (day === parisDayStr(new Date(now.getTime() + 86400000))) return `demain ${h}`;
  return `${jm} ${h}`;
}

/**
 * RDV raté : libellé "le 25/07 à 14h" quand le RDV tombait un jour Paris STRICTEMENT antérieur à
 * aujourd'hui — pour la carte de sprint (« ⏰ RDV raté (était prévu le 25/07 à 14h) »). Renvoie null
 * si le RDV est aujourd'hui, futur, sans heure ou invalide → la carte garde l'affichage horaire normal.
 */
function fmtRdvRateJour(rdvDatetime, now = new Date()) {
  const e = rdvEpoch(rdvDatetime);
  if (isNaN(e)) return null;
  const day = parisDayStr(e);
  const today = parisDayStr(now);
  if (!day || !today || day >= today) return null; // seulement un jour strictement passé
  const h = fmtRdvHeure(rdvDatetime);
  return `le ${day.slice(8, 10)}/${day.slice(5, 7)} à ${h}`;
}

module.exports = { rdvEpoch, minutesUntil, parisDayStr, isSameParisDay, fmtRdvHeure, fmtRdvJourHeure, fmtRdvRateJour, parisMinutesOfDay, parisHour };
