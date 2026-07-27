/**
 * snapss/crm-sync.js — Écriture CRM Snapss APRÈS confirmation d'un call (le "oui" d'Arthur).
 * Lit l'analyse (calls.analysis) + le prospect (snapss_id, statut courant), valide le statut,
 * gère l'incrément NRP, écrit statut + note dans le CRM, resynchronise prospects.statut.
 * INTERDIT : jamais de POST /leads/:id/close (close = manuel). Aucun appel close ici.
 * Garde-fou : n'écrit RÉELLEMENT que si SNAPSS_CRM_WRITE_MODE l'autorise (off = simulation).
 */

const { supabase } = require('../../shared/supabase');
const { patchLeadStatus, postLeadNote } = require('./client');
const { STATUTS } = require('../calls/analyze');
const { rdvEpoch } = require('./rdv-time');

/**
 * rdvAt à pousser au CRM Snapss : UNIQUEMENT pour un statut RDV_PRIS avec une heure PRÉCISE.
 * rdv_datetime (naïf Paris "2026-07-20T14:30" ou déjà tz-aware) → ISO 8601 vrai UTC (format
 * vérifié du champ Snapss). Date sans heure → null : on n'invente JAMAIS un T00:00.
 * @returns {?string} ISO UTC ou null (null = clé omise du PATCH, la valeur CRM est préservée)
 */
function rdvAtPourCrm(statut, rdvDatetime) {
  if (statut !== 'RDV_PRIS' || !rdvDatetime) return null;
  const e = rdvEpoch(rdvDatetime); // NaN si pas d'heure exploitable (jamais de fausse heure)
  return isNaN(e) ? null : new Date(e).toISOString();
}

const NRP_ORDER = ['NRP_1', 'NRP_2', 'NRP_3'];
const isNrp = (s) => typeof s === 'string' && s.startsWith('NRP_');

/** Statut à écrire : NRP → incrément depuis le statut courant (jamais NRP_1 en dur). */
function resolveStatut(detected, current) {
  if (!isNrp(detected)) return detected;
  if (!isNrp(current)) return 'NRP_1';
  const i = NRP_ORDER.indexOf(current);
  return i < 0 ? 'NRP_1' : NRP_ORDER[Math.min(i + 1, NRP_ORDER.length - 1)]; // cap NRP_3
}

/**
 * Statut à écrire quand le closer clique NRP dans le tunnel (déduction DÉTERMINISTE, aucun LLM —
 * le clic NRP peut arriver sans vocal). Un lead qui était en RDV_PRIS et ne répond pas = **NO_SHOW**
 * (rdv manqué), pas une simple tentative NRP. Sinon, incrément NRP normal (NRP_1→2→3).
 * @param {?string} current - statut courant du prospect
 * @returns {string} 'NO_SHOW' si RDV_PRIS, sinon le NRP incrémenté
 */
function resolveNrpClick(current) {
  if (current === 'RDV_PRIS') return 'NO_SHOW';
  return resolveStatut('NRP_1', current);
}

/** Autorisation d'écriture réelle. off = simulation (défaut). */
function canWrite(snapssId) {
  const mode = (process.env.SNAPSS_CRM_WRITE_MODE || 'off').toLowerCase();
  if (mode === 'on') return true;
  if (mode === 'allowlist') {
    const allow = (process.env.SNAPSS_CRM_WRITE_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
    return allow.includes(String(snapssId));
  }
  return false;
}

/**
 * Écrit dans le CRM Snapss le résultat d'un call confirmé, sous la clé DU closer.
 * @param {string} callId
 * @param {{id:string}} prospect
 * @param {{apiKey?:string}} [closer] - closer courant : SA clé signe les écritures (repli env si absent).
 * @returns {Promise<{simulated:boolean, statut:?string, statutOk:boolean,
 *   noteAttempted:boolean, noteOk:boolean, skippedReason:?string}>}
 */
async function syncConfirmedCall(callId, prospect, closer) {
  const apiKey = closer && closer.apiKey;
  const out = { simulated: false, statut: null, statutOk: false, noteAttempted: false, noteOk: false, skippedReason: null };
  if (!supabase) { out.skippedReason = 'Supabase indisponible'; return out; }

  // 1. Analyse du call (statut détecté + note fondateurs)
  const { data: call } = await supabase.from('calls').select('analysis').eq('id', callId).maybeSingle();
  const analysis = call && call.analysis ? call.analysis : {};
  const detected = analysis.statut_detecte || null;
  const note = (analysis.note_fondateurs || '').trim();

  // 2. Prospect : snapss_id (pour l'URL) + statut courant (pour l'incrément NRP)
  const { data: p } = await supabase.from('prospects').select('snapss_id, statut').eq('id', prospect.id).maybeSingle();
  if (!p || !p.snapss_id) { out.skippedReason = 'prospect sans snapss_id (non rattaché au CRM)'; return out; }

  // 3. Statut à écrire + validation enum obligatoire
  const statut = resolveStatut(detected, p.statut);
  if (!statut || !STATUTS.includes(statut)) {
    out.skippedReason = `statut détecté invalide/absent (${detected || '—'})`;
    // Pas de statut valide → on n'écrit ni statut ni MAJ base ; on tente quand même la note.
  } else {
    out.statut = statut;
  }

  const allowed = canWrite(p.snapss_id);
  const wantNote = note.length > 0;
  out.simulated = Boolean(out.statut || wantNote) && !allowed;

  // 4. Écriture statut (si valide + autorisé)
  if (out.statut && allowed) {
    const nowIso = new Date().toISOString();
    // LOCAL immédiat (statut + dernier_appel_at) — le trieur lit prospects, il doit refléter
    // l'action tout de suite (avant même la réponse CRM). L'échec CRM ne défait pas le local.
    await supabase.from('prospects').update({ statut: out.statut, dernier_appel_at: nowIso, updated_at: nowIso }).eq('id', prospect.id);
    // RDV_PRIS avec heure précise → pousse AUSSI la date au champ calendrier Snapss (rdvAt),
    // en plus de la colonne locale rdv_datetime (applyLocalScheduling). null → clé omise,
    // le rdvAt existant côté CRM n'est jamais écrasé par un vide.
    const rdvAt = rdvAtPourCrm(out.statut, analysis.rdv_datetime);
    const r = await patchLeadStatus(p.snapss_id, out.statut, apiKey, rdvAt);
    out.statutOk = r.ok;
    out.rdvAtPushed = r.ok && !!rdvAt;
    if (!r.ok) out.skippedReason = out.skippedReason || `CRM statut ${r.status}`;
  }

  // 6. Note (indépendante du statut)
  if (wantNote) {
    out.noteAttempted = true;
    if (allowed) {
      const r = await postLeadNote(p.snapss_id, note, apiKey);
      out.noteOk = r.ok;
    }
  }

  return out;
}

/**
 * Écrit en LOCAL (table prospects) les colonnes de planning issues de l'analyse du call :
 *  - rdv_datetime : repris de calls.analysis, écrit SEULEMENT si non-null (un call sans RDV
 *    n'efface pas un RDV déjà noté).
 *  - date_relance : nouvelle valeur si dictée ; sinon remise à null (échéance consommée par
 *    l'appel), SAUF si l'appel est un NRP (la date venait du prospect, on la garde).
 *  - dernier_appel_at : horodatage courant, TOUJOURS mis à jour (rotation anti-rappel).
 * Indépendant du mode d'écriture CRM (données LOCALES, jamais poussées à l'API Snapss).
 * Ne lève jamais. @returns {{ok:boolean, rdv_datetime:?string, date_relance:?string, dernier_appel_at:string}}
 */
async function applyLocalScheduling(callId, prospectId) {
  const nowIso = new Date().toISOString();
  const out = { ok: false, rdv_datetime: null, date_relance: null, dernier_appel_at: nowIso };
  if (!supabase) return out;
  try {
    const { data: call } = await supabase.from('calls').select('analysis').eq('id', callId).maybeSingle();
    const analysis = (call && call.analysis) || {};
    const patch = { dernier_appel_at: nowIso };
    if (analysis.rdv_datetime) patch.rdv_datetime = analysis.rdv_datetime;
    // date_relance : nouvelle valeur si dictée ; sinon REMISE À NULL quand l'appel a ABOUTI —
    // l'échéance de rappel est CONSOMMÉE (sans ça, un APPELER "mûr" resterait boosté en tête de
    // file tous les jours, revue 2026-07-15). EXCEPTION NRP : l'appel n'a pas abouti, l'info
    // "absent jusqu'au X" venait du prospect et reste valable → on ne l'efface pas.
    if (analysis.date_relance) patch.date_relance = analysis.date_relance;
    else if (!/^NRP/.test(analysis.statut_detecte || '')) patch.date_relance = null;

    const { error } = await supabase.from('prospects').update(patch).eq('id', prospectId);
    if (error) { console.error('[crm-sync] applyLocalScheduling KO:', error.message); return out; }
    out.ok = true;
    out.rdv_datetime = patch.rdv_datetime || null;
    out.date_relance = patch.date_relance || null;
    return out;
  } catch (err) {
    console.error('[crm-sync] applyLocalScheduling KO:', err.message);
    return out;
  }
}

/**
 * Écrit un statut donné sur un prospect (bouton NRP du tunnel, agent) — même garde-fou que
 * syncConfirmedCall. Valide l'enum, respecte SNAPSS_CRM_WRITE_MODE (off = simulation, rien écrit).
 * En mode réel : écrit `prospects.statut` + `dernier_appel_at` en LOCAL IMMÉDIATEMENT (avant/
 * indépendamment du PATCH CRM, pour que le trieur reflète l'action tout de suite), PUIS pousse au
 * CRM. Un échec CRM laisse le local en avance ; la resync réconcilie mais la garde "local récent
 * gagne" (sync.js) protège 30 min.
 * @param {?string} [rdvDatetime] - "YYYY-MM-DDTHH:MM" (naïf Paris) : écrit dans
 *   prospects.rdv_datetime ET poussé au CRM (rdvAt) si le statut est RDV_PRIS avec heure précise
 *   (mêmes règles que syncConfirmedCall — le trieur saura QUAND le RDV est dû, tâche 5 2026-07-27).
 * Ne lève jamais. @returns {{ok:boolean, simulated:boolean, statut:?string, skippedReason:?string}}
 */
async function writeStatut(prospectId, statut, closer, rdvDatetime) {
  const out = { ok: false, simulated: false, statut: null, skippedReason: null };
  if (!supabase) { out.skippedReason = 'Supabase indisponible'; return out; }
  if (!statut || !STATUTS.includes(statut)) { out.skippedReason = `statut invalide (${statut || '—'})`; return out; }
  const { data: p } = await supabase.from('prospects').select('snapss_id').eq('id', prospectId).maybeSingle();
  if (!p || !p.snapss_id) { out.skippedReason = 'prospect sans snapss_id'; return out; }

  out.statut = statut;
  const allowed = canWrite(p.snapss_id);
  out.simulated = !allowed;
  if (!allowed) return out; // simulation : rien écrit (ni CRM ni base)

  const nowIso = new Date().toISOString();
  // 1. LOCAL immédiat (statut + dernier_appel_at, + rdv_datetime si fourni) — le trieur lit
  //    prospects : le local doit refléter l'action TOUT DE SUITE, sans attendre la resync 20 min.
  const patch = { statut, dernier_appel_at: nowIso, updated_at: nowIso };
  if (rdvDatetime && statut === 'RDV_PRIS') patch.rdv_datetime = rdvDatetime;
  await supabase.from('prospects').update(patch).eq('id', prospectId);
  // 2. CRM distant sous la clé DU closer (l'échec CRM ne défait pas le local ; la resync réconcilie).
  //    rdvAt : null si pas RDV_PRIS/pas d'heure exploitable → clé omise, jamais de faux rdvAt.
  const r = await patchLeadStatus(p.snapss_id, statut, closer && closer.apiKey, rdvAtPourCrm(statut, rdvDatetime));
  out.ok = r.ok;
  if (!r.ok) out.skippedReason = `CRM statut ${r.status}`;
  return out;
}

module.exports = { syncConfirmedCall, resolveStatut, resolveNrpClick, applyLocalScheduling, writeStatut, rdvAtPourCrm };
