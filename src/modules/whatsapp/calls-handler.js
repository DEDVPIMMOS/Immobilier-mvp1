/**
 * calls-handler.js — Detection audio appel commercial + commande /appel + confirmation du lead.
 * Apres analyse : matching prospect → confirmation Arthur → wiring calls.prospect_id (notre base).
 * AUCUN PATCH/POST vers l'API Snapss ici (MAJ statut/note CRM = etape suivante).
 */

const { processCall } = require('../calls/pipeline');
const { downloadMedia, sendTextMessage } = require('./client');
const { getSession } = require('./flows');
const { saveSession } = require('./session-store');
const { matchProspect, summaryLine, buildConfirmationMessage, linkCallToProspect, prospectLabel } = require('../snapss/matching');
const { syncConfirmedCall } = require('../snapss/crm-sync');

const YES_RE = /^\s*(oui|ok|yes|ouais|valide|exact|parfait|c'?est (ca|ça)|\u{1F44D})/iu;
const NO_RE = /^\s*(non|nan|no|annule|annuler)\b/i;

/**
 * Commande /appel : neutralisee. Tout vocal declenche desormais le CR directement.
 * No-op qui informe juste l'utilisateur.
 */
async function handleAppelCommand(from) {
  await sendTextMessage(from, "Plus besoin de /appel : envoie directement ton vocal.").catch(() => {});
}

/**
 * Gere tout message audio : declenche TOUJOURS un CR Snapss (plus besoin de /appel).
 * Aucun vocal ne doit atteindre le legacy immo → ne renvoie jamais false pour un audio.
 * Si une confirmation etait en cours (attente_confirmation_lead), on l'abandonne et on
 * repart sur un nouveau CR.
 * Download → pipeline calls → matching prospect → message de confirmation.
 * @returns {Promise<boolean>} true (l'audio est toujours pris en charge)
 */
async function handleCallAudio(msg) {
  const from = msg.from;
  const session = await getSession(from);

  // Nouveau vocal : on repart de zero. Abandonne toute confirmation en cours.
  session.state = 'idle';
  delete session.pending_call;
  const mediaId = msg.audio?.id;
  const mimeType = msg.audio?.mime_type || 'audio/ogg';

  if (!mediaId) {
    console.error('[calls-handler] Audio sans mediaId');
    await saveSession(from, session);
    return true;
  }

  console.log(`[calls-handler] Audio appel recu de ${from} — mediaId: ${mediaId}`);

  let buffer;
  try {
    buffer = await downloadMedia(mediaId);
    console.log(`[calls-handler] Download OK (${(buffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error('[calls-handler] Download failed:', err.message);
    await saveSession(from, session);
    await sendTextMessage(from, "Echec du telechargement. Reenvoie l'audio.").catch(() => {});
    return true;
  }

  let result;
  try {
    result = await processCall(buffer, msg.id, mimeType);
  } catch (err) {
    console.error('[calls-handler] Pipeline failed:', err.message);
    await saveSession(from, session);
    const txt = err.error_step === 'transcription'
      ? "Transcription impossible, reenvoie l'audio."
      : "Erreur pendant l'analyse. Reessaie.";
    await sendTextMessage(from, txt).catch(() => {});
    return true;
  }

  // Pas d'analyse exploitable (trop court / JSON imparsable) → feedback simple, pas de matching.
  if (!result.analysis) {
    await saveSession(from, session);
    await sendTextMessage(from, result.feedback).catch(() => {});
    return true;
  }

  // Matching prospect → confirmation fusionnee (lead + ce qu'on a compris).
  try {
    const match = await matchProspect(result.analysis);
    const summary = summaryLine(result.analysis);
    session.state = 'attente_confirmation_lead';
    session.pending_call = {
      call_id: result.callId,
      candidates: match.matches.map((p) => ({ id: p.id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact })),
      summary,
    };
    await saveSession(from, session);
    await sendTextMessage(from, buildConfirmationMessage(match, summary)).catch(() => {});
  } catch (err) {
    console.error('[calls-handler] Matching failed:', err.message);
    await saveSession(from, session); // state deja 'idle'
    await sendTextMessage(from, result.feedback).catch(() => {});
  }
  return true;
}

/** Finalise : ecrit calls.prospect_id (interne), pousse statut+note au CRM Snapss, confirme, reset. */
async function finalizeLink(from, session, callId, prospect) {
  await linkCallToProspect(callId, prospect.id);
  session.state = 'idle';
  delete session.pending_call;
  await saveSession(from, session);

  let crmLine = '';
  try {
    const r = await syncConfirmedCall(callId, prospect);
    crmLine = formatCrmLine(prospect, r);
  } catch (err) {
    console.error('[calls-handler] CRM sync failed:', err.message);
    crmLine = '\n⚠️ Écriture CRM impossible (voir logs). Call lié en base quand même.';
  }
  await sendTextMessage(from, `✅ Call lié à ${prospectLabel(prospect)}.${crmLine}`).catch(() => {});
}

/** Formate le compte-rendu CRM pour Arthur (réel vs simulation vs skip). */
function formatCrmLine(prospect, r) {
  if (r.skippedReason && !r.statut && !r.noteAttempted) return `\n⚠️ CRM non mis à jour : ${r.skippedReason}.`;
  const bits = [];
  if (r.statut) bits.push(r.simulated ? `statut → ${r.statut}` : (r.statutOk ? `passé en ${r.statut}` : `statut ${r.statut} (échec)`));
  if (r.noteAttempted) bits.push(r.simulated ? 'note' : (r.noteOk ? 'note ajoutée' : 'note (échec)'));
  const body = bits.length ? bits.join(', ') : (r.skippedReason || 'rien à écrire');
  return r.simulated ? `\n🧪 Simulation (écriture CRM désactivée) : ${body}.` : `\n${prospect.nom_entreprise} ${body}.`;
}

/**
 * Gere la reponse d'Arthur a la confirmation de lead (etat attente_confirmation_lead).
 * @returns {Promise<boolean>} true si gere
 */
async function handleLeadConfirmation(from, text) {
  const session = await getSession(from);
  if (session.state !== 'attente_confirmation_lead' || !session.pending_call) return false;

  const pending = session.pending_call;
  const candidates = pending.candidates || [];
  const t = (text || '').trim();
  const isYes = YES_RE.test(t);
  const isNo = NO_RE.test(t);
  const numMatch = t.match(/^\s*(\d{1,2})\s*$/);

  // 1 seul candidat : oui → lie, non → re-precise
  if (candidates.length === 1) {
    if (isYes) { await finalizeLink(from, session, pending.call_id, candidates[0]); return true; }
    if (isNo) {
      session.pending_call = { call_id: pending.call_id, candidates: [], summary: pending.summary };
      await saveSession(from, session);
      await sendTextMessage(from, "OK. Donne le nom exact de l'entreprise (ou « non » pour ne rien lier).").catch(() => {});
      return true;
    }
    await sendTextMessage(from, 'Reponds « oui » ou « non ».').catch(() => {});
    return true;
  }

  // Plusieurs candidats : numero → lie, non → re-precise
  if (candidates.length > 1) {
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      if (idx >= 0 && idx < candidates.length) { await finalizeLink(from, session, pending.call_id, candidates[idx]); return true; }
      await sendTextMessage(from, `Numero invalide. Choisis entre 1 et ${candidates.length}, ou « non ».`).catch(() => {});
      return true;
    }
    if (isNo) {
      session.pending_call = { call_id: pending.call_id, candidates: [], summary: pending.summary };
      await saveSession(from, session);
      await sendTextMessage(from, "OK. Donne le nom exact de l'entreprise (ou « non » pour ne rien lier).").catch(() => {});
      return true;
    }
    await sendTextMessage(from, `Reponds par le numero (1-${candidates.length}) ou « non ».`).catch(() => {});
    return true;
  }

  // Aucun candidat (ou re-precision demandee) : Arthur tape un nom d'entreprise.
  if (isNo) {
    session.state = 'idle';
    delete session.pending_call;
    await saveSession(from, session);
    await sendTextMessage(from, "OK, j'annule. Le call reste non lie.").catch(() => {});
    return true;
  }
  const match = await matchProspect({ societe: t, lead_evoque: null });
  if (match.status === 'none') {
    await sendTextMessage(from, `Toujours rien pour « ${t} ». Reessaie un autre nom, ou « non ».`).catch(() => {});
    return true;
  }
  session.pending_call = {
    call_id: pending.call_id,
    candidates: match.matches.map((p) => ({ id: p.id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact })),
    summary: pending.summary,
  };
  await saveSession(from, session);
  await sendTextMessage(from, buildConfirmationMessage(match, pending.summary || '')).catch(() => {});
  return true;
}

module.exports = { handleAppelCommand, handleCallAudio, handleLeadConfirmation };
