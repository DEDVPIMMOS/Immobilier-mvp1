/**
 * snapss/rdv-greeting.js — Briefing RDV du jour sur SALUTATION (F1c, variante « bonjour immos »).
 *
 * Décision produit : Arthur ne veut PAS d'un briefing automatique à heure fixe, mais le briefing
 * quand IL salue Immos (« bonjour », « salut immos », …). Ce module détecte la salutation et répond
 * avec la liste des RDV du jour, triés chronologiquement (heure · nom · entreprise).
 *
 * ZÉRO DOUBLON : réutilise les helpers du cron RDV (rdv-cron.rdvsFromRows/rdvLabel, qui s'appuient
 * eux-mêmes sur rdv-time pour le fuseau) et le scoping multi-closer de briefing.js. La logique
 * d'interprétation de l'heure vit à UN seul endroit (rdv-time). Aucune écriture, aucune I/O CRM.
 *
 * Branché dans whatsapp/routes.js, en session idle uniquement (avant l'assistant snapss). Pas de
 * tiret long dans les messages (règle produit) : séparateur « · ».
 */

'use strict';

const { resolveCloser, UNKNOWN_MSG } = require('./closers');
const { runSyncSafe, fetchProspectRows } = require('./briefing');
const { getLiveSnapshot } = require('./sync');
const { rdvsFromRows, rdvLabel } = require('./rdv-cron');
const { sendTextMessage } = require('../whatsapp/client');

const SELECT = 'id, snapss_id, nom_entreprise, nom_contact, statut, rdv_datetime, date_relance';

// Throttle de resync par closer : 5 « salut » d'affilée ne doivent pas déclencher 5 GET /leads
// complets (rate limit 60/min partagé). Snapshot récent → réutilisé, sinon resync sous SA clé.
const SYNC_TTL_MS = 5 * 60 * 1000;
async function snapshotThrottled(closer, now) {
  const s = getLiveSnapshot(closer.numero);
  if (s.ids && s.ids.size && now.getTime() - s.at < SYNC_TTL_MS) return { ok: true, ids: s.ids, at: s.at };
  return runSyncSafe(closer);
}

// Salutation PURE = déclencheur. Un mot d'accueil, éventuellement suivi de « immos »/« immo », et
// RIEN d'autre (le « $» garantit qu'un « bonjour, fais-moi un recap » ne matche pas → part à l'assistant).
const GREETING_RE = /^\s*(?:bonjour|bonsoir|salut|coucou|hello|hey|yo|wesh|bjr|slt|hi|hola|good\s*morning|gm)\b[\s,!.]*(?:immos?|immo)?[\s,!.…]*$/i;

/** Le texte est-il une pure salutation ? (exposé pour test) */
function isGreeting(text) {
  return GREETING_RE.test(String(text || '').trim());
}

/** Message de briefing (salutation). Trié chrono, aucun tiret long. `nom` = signature du closer. */
function formatGreetingBrief(rdvs, nom) {
  const hi = nom ? `Bonjour ${String(nom).trim()} !` : 'Bonjour !';
  if (!rdvs || !rdvs.length) {
    return `☀️ ${hi}\nAucun RDV programmé aujourd'hui.\nTape « go » pour lancer ton sprint d'appels.`;
  }
  const lines = [`☀️ ${hi} Tes RDV du jour (${rdvs.length}) :`];
  for (const r of rdvs) lines.push(`• ${r.aCaler ? 'à caler aujourd\'hui' : (r.heure || '?')} · ${rdvLabel(r)}`);
  lines.push('Bonne journée. Tape « go » quand tu veux appeler.');
  return lines.join('\n');
}

/**
 * Salutation → briefing des RDV du jour du closer. Appelé par routes.js en session idle.
 * @returns {Promise<boolean>} true si c'était une salutation (message consommé).
 */
async function handleGreetingBrief(from, text) {
  if (!isGreeting(text)) return false;
  const { closer } = await resolveCloser(from); // numéro inconnu → refus strict (aucun lead)
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }
  const now = new Date();
  let rdvs = [];
  try {
    const snap = await snapshotThrottled(closer, now); // snapshot récent réutilisé, sinon sync sous SA clé
    const rows = await fetchProspectRows(SELECT);     // lecture paginée prospects
    rdvs = rdvsFromRows(rows, snap, now);             // scopé au closer (fail-closed) + tri chrono + heure Paris
  } catch (e) {
    console.warn('[rdv-greeting] briefing KO:', e.message);
  }
  await sendTextMessage(from, formatGreetingBrief(rdvs, closer.nom)).catch(() => {});
  return true;
}

module.exports = { handleGreetingBrief, isGreeting, formatGreetingBrief, GREETING_RE };
