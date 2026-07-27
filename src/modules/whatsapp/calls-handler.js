/**
 * calls-handler.js — Detection audio appel commercial + confirmation conversationnelle du lead.
 * Apres analyse : matching prospect → confirmation Arthur (oui/non/numero, correction texte
 * ou vocale via confirmation-brain) → wiring calls.prospect_id + ecriture CRM (crm-sync).
 * L'ecriture CRM ne part JAMAIS sans un « oui » explicite d'Arthur.
 */

const { processCall } = require('../calls/pipeline');
const { downloadMedia, sendTextMessage } = require('./client');
const { getSession } = require('./flows');
const { saveSession } = require('./session-store');
const { matchProspect, summaryLine, linkCallToProspect, prospectLabel } = require('../snapss/matching');
const { syncConfirmedCall, applyLocalScheduling } = require('../snapss/crm-sync');
const { interpretConfirmationReply, applyCorrections } = require('../snapss/confirmation-brain');
const { transcribeAudio } = require('../calls/transcribe');
const { resolveCloser, UNKNOWN_MSG } = require('../snapss/closers');

// Stricts : ne matchent que la reponse SEULE. "oui mais…" → cerveau (sinon correction perdue).
const YES_RE = /^\s*(oui|ok|yes|ouais|valide|exact|parfait|c'?est (ca|ça)|\u{1F44D})\s*[!.]*\s*$/iu;
const NO_RE = /^\s*(non|nan|no|annule|annuler)\s*[!.]*\s*$/i;

// Au-dela de ce delai, une confirmation en attente est perimee : un vocal repart en CR normal
// (sinon la session reste coincee et aspire tous les vocaux comme des "corrections").
const PENDING_TTL_MS = 15 * 60 * 1000;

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
 * Vocal pendant attente_confirmation_lead : interprete en contexte (correction/confirmation/
 * choix/annulation via le cerveau de confirmation) — seul un vrai nouveau CR abandonne
 * la confirmation en cours.
 * Download → pipeline calls → matching prospect → message de confirmation.
 * @returns {Promise<boolean>} true (l'audio est toujours pris en charge)
 */
async function handleCallAudio(msg) {
  const from = msg.from;
  const session = await getSession(from);
  const mediaId = msg.audio?.id;
  const mimeType = msg.audio?.mime_type || 'audio/ogg';
  const pending = session.state === 'attente_confirmation_lead' && session.pending_call ? session.pending_call : null;

  if (!mediaId) {
    console.error('[calls-handler] Audio sans mediaId');
    return true;
  }

  // ⭐ TUNNEL — vocal juste après un bouton « Répondu » : rattaché au lead du bouton
  // (session.tunnel_lead_id), SANS matching par nom. DOIT rester EN AMONT du matching
  // automatique ci-dessous (sinon le vocal repartirait en CR générique). handleCallAudio
  // capte TOUT audio, donc c'est le bon endroit unique pour intercepter.
  if (session.state === 'attente_vocal_repondu' && session.tunnel_lead_id) {
    const { handleRepondVocal } = require('../snapss/tunnel');
    return await handleRepondVocal(msg, session);
  }

  // ⭐ TUNNEL — vocal pendant la boucle de retouche du recap : c'est une instruction de modif
  // dictée, PAS un nouveau CR. Même impératif : EN AMONT du matching.
  if (session.state === 'tunnel_retouche_recap' && session.tunnel_recap) {
    const { handleRecapRetoucheVocal } = require('../snapss/tunnel');
    return await handleRecapRetoucheVocal(msg);
  }

  // ⭐ TUNNEL — vocal pendant « Besoin d'un recap ? (oui / non) » : transcrit et rejoué comme
  // un oui/non, sinon il partirait en CR générique et écraserait l'état du tunnel.
  if (session.state === 'tunnel_attente_recap' && session.tunnel_recap) {
    const { handleRecapOuiNonVocal } = require('../snapss/tunnel');
    return await handleRecapOuiNonVocal(msg);
  }

  // ⭐ CR HORS TUNNEL (« cr [lead] », tâche 4) : vocal rattaché au lead PRÉ-CIBLÉ par la commande,
  // sans matching par nom, sans toucher au sprint. Même impératif : EN AMONT du CR générique.
  // (handleCrVocal renvoie false si l'état est périmé → le vocal repart en CR générique normal.)
  if (session.state === 'attente_vocal_cr' && session.cr_lead) {
    const { handleCrVocal } = require('../snapss/cr-libre');
    if (await handleCrVocal(msg, session)) return true;
  }

  // MULTI-CLOSER : ce chemin analyse + matche + écrit au CRM → exige un closer reconnu.
  // Numéro inconnu → message clair, aucun traitement (Décision 3 strict).
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

  console.log(`[calls-handler] Audio appel recu de ${from} — mediaId: ${mediaId}`);

  let buffer;
  try {
    buffer = await downloadMedia(mediaId);
    console.log(`[calls-handler] Download OK (${(buffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error('[calls-handler] Download failed:', err.message);
    await sendTextMessage(from, "Echec du telechargement. Reenvoie l'audio.").catch(() => {});
    return true;
  }

  // Vocal pendant une confirmation : reponse en contexte, pas forcement un nouveau CR.
  // Confirmation perimee (ou sans horodatage = ancienne version) → nouveau CR direct.
  const pendingFresh = pending && pending.created_at && Date.now() - pending.created_at < PENDING_TTL_MS;
  if (pending && pendingFresh) {
    try {
      const t = await transcribeAudio(buffer, mimeType);
      if (t && t.transcript_raw) {
        const decision = await interpretConfirmationReply(t.transcript_raw, pending);
        if (decision && decision.intent !== 'nouveau_cr') {
          await applyBrainDecision(from, session, pending, decision, closer);
          return true;
        }
      }
    } catch (err) {
      console.error('[calls-handler] Interpretation vocal confirmation failed:', err.message);
    }
    // nouveau_cr (ou transcription/interpretation KO) → flux CR normal ci-dessous
  }

  // ⭐ PIVOT AGENT (2026-07-24, IMMOS_AGENT=on — défaut off) : vocal HORS SPRINT et hors
  // confirmation → transcrit UNE fois puis passé en TEXTE à l'agent qui décide (récit d'appel →
  // outil traiter_compte_rendu = pipeline CR historique SANS re-transcription ; question/consigne
  // → réponse directe). Sprint actif (session.tunnel) ou confirmation en cours : rien ne change.
  // Transcription ou agent KO → chemin CR historique ci-dessous (le vocal n'est jamais perdu).
  let preTr = null;
  const { agentEnabled, handleAgentTranscript } = require('../snapss/agent');
  if (agentEnabled() && !session.tunnel && !pending) {
    try {
      preTr = await transcribeAudio(buffer, mimeType);
      const raw = preTr && preTr.transcript_raw ? preTr.transcript_raw.trim() : '';
      if (raw && await handleAgentTranscript(from, raw, { buffer, msgId: msg.id, mimeType, pretranscribed: preTr })) return true;
    } catch (e) {
      console.warn('[calls-handler] pré-transcription agent KO → CR historique:', e.message);
      preTr = null;
    }
  }

  // Nouveau CR : on repart de zero. Abandonne toute confirmation en cours.
  session.state = 'idle';
  delete session.pending_call;

  let result;
  try {
    result = await processCall(buffer, msg.id, mimeType, preTr || undefined);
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

  // Matching prospect (scopé au closer) → confirmation fusionnee (lead + ce qu'on a compris).
  try {
    const match = await matchProspect(result.analysis, closer);
    const summary = summaryLine(result.analysis);
    session.state = 'attente_confirmation_lead';
    session.pending_call = {
      call_id: result.callId,
      candidates: match.matches.map((p) => ({ id: p.id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact })),
      summary,
      created_at: Date.now(),
    };
    await saveSession(from, session);
    // 2-3 candidats → boutons de désambiguïsation (clic = choix du numéro), sinon texte historique.
    const { sendConfirmationLead } = require('../snapss/disambiguation');
    await sendConfirmationLead(from, match, summary, session.pending_call.created_at);
  } catch (err) {
    console.error('[calls-handler] Matching failed:', err.message);
    await saveSession(from, session); // state deja 'idle'
    await sendTextMessage(from, result.feedback).catch(() => {});
  }
  return true;
}

/** Finalise : ecrit calls.prospect_id (interne), pousse statut+note au CRM Snapss (clé DU closer), confirme, reset. */
async function finalizeLink(from, session, callId, prospect, closer) {
  await linkCallToProspect(callId, prospect.id);
  // Écrit rdv_datetime / date_relance (depuis l'analyse) + dernier_appel_at sur le prospect.
  // Local, non-destructif, indépendant du mode d'écriture CRM.
  await applyLocalScheduling(callId, prospect.id).catch((e) => console.error('[calls-handler] scheduling KO:', e.message));
  session.state = 'idle';
  delete session.pending_call;
  await saveSession(from, session);

  let crmLine = '';
  try {
    const r = await syncConfirmedCall(callId, prospect, closer);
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
  return r.simulated ? `\n🧪 Simulation (écriture CRM désactivée) : ${body}.` : `\n${prospectLabel(prospect)} ${body}.`;
}

/**
 * Applique la decision du cerveau de confirmation (texte ou vocal interprete).
 * Correction → MAJ calls.analysis + re-propose. Jamais d'ecriture CRM sans « oui » explicite.
 */
async function applyBrainDecision(from, session, pending, decision, closer) {
  const candidates = pending.candidates || [];
  const { intent, choix_numero, corrections } = decision;

  if (intent === 'annuler') {
    session.state = 'idle';
    delete session.pending_call;
    await saveSession(from, session);
    await sendTextMessage(from, "OK, j'annule. Le call reste non lie.").catch(() => {});
    return;
  }

  if (intent === 'choix' && choix_numero != null && candidates[choix_numero - 1]) {
    await finalizeLink(from, session, pending.call_id, candidates[choix_numero - 1], closer);
    return;
  }

  if (intent === 'confirmer') {
    if (candidates.length === 1) {
      await finalizeLink(from, session, pending.call_id, candidates[0], closer);
      return;
    }
    if (candidates.length > 1) {
      await sendTextMessage(from, `Lequel ? Reponds par le numero (1-${candidates.length}) ou « non ».`).catch(() => {});
      return;
    }
    // Aucun candidat : rien a valider tant qu'on n'a pas de lead.
    await sendTextMessage(from, "Il n'y a pas encore de lead a lier. Donne le nom exact de l'entreprise (ou « non » pour annuler).").catch(() => {});
    return;
  }

  if (intent === 'corriger' && corrections && (corrections.statut_detecte || corrections.next_action_date || corrections.rdv_texte || corrections.note_complement)) {
    const updated = await applyCorrections(pending.call_id, corrections);
    if (updated) {
      pending.summary = summaryLine(updated);
      pending.created_at = Date.now(); // interaction → la confirmation reste fraiche
      session.pending_call = pending;
      await saveSession(from, session);
      const rdvBit = corrections.rdv_texte ? ` RDV: ${corrections.rdv_texte} ajoute a la note.` : '';
      // Sans candidat, rien a valider : on demande le lead au lieu d'un « oui » qui ne menerait nulle part.
      if (candidates.length === 0) {
        await sendTextMessage(from, `📝 Corrige : ${pending.summary}.${rdvBit}\nIl me manque le lead : donne le nom exact de l'entreprise (ou « non » pour annuler).`).catch(() => {});
        return;
      }
      const who = candidates.length === 1 ? `${prospectLabel(candidates[0])} — ` : '';
      await sendTextMessage(from, `📝 Corrige : ${who}${pending.summary}.${rdvBit}\nJe valide ? (oui / non)`).catch(() => {});
      return;
    }
    await sendTextMessage(from, "Je n'ai pas pu appliquer la correction. Reessaie, ou reponds « oui » / « non ».").catch(() => {});
    return;
  }

  if (intent === 'nouveau_cr') {
    await sendTextMessage(from, 'Pour un nouveau compte-rendu, envoie un vocal.').catch(() => {});
    return;
  }

  // autre / correction vide
  await sendTextMessage(from, 'Tu peux repondre « oui » / « non », corriger (ex. « en fait c\'est RDV_PRIS jeudi 19h30 ») ou « annuler ».').catch(() => {});
}

/**
 * Reponse texte non comprise par les fast-paths → cerveau de confirmation.
 * @returns {Promise<boolean>} true (toujours gere)
 */
async function handleSmartReply(from, session, pending, text, closer) {
  const decision = await interpretConfirmationReply(text, pending);
  if (!decision) {
    const candidates = pending.candidates || [];
    const fallback = candidates.length > 1
      ? `Reponds par le numero (1-${candidates.length}) ou « non ».`
      : 'Reponds « oui » ou « non ».';
    await sendTextMessage(from, fallback).catch(() => {});
    return true;
  }
  await applyBrainDecision(from, session, pending, decision, closer);
  return true;
}

/**
 * Gere la reponse d'Arthur a la confirmation de lead (etat attente_confirmation_lead).
 * MULTI-CLOSER : lie + écrit au CRM sous la clé DU closer ; numéro inconnu → refus (aucune écriture).
 * @returns {Promise<boolean>} true si gere
 */
async function handleLeadConfirmation(from, text) {
  const session = await getSession(from);
  if (session.state !== 'attente_confirmation_lead' || !session.pending_call) return false;

  // Closer reconnu obligatoire : cette étape lie le call et écrit au CRM.
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return true; }

  const pending = session.pending_call;
  const candidates = pending.candidates || [];
  const t = (text || '').trim();
  const isYes = YES_RE.test(t);
  const isNo = NO_RE.test(t);
  const numMatch = t.match(/^\s*(\d{1,2})\s*$/);

  // 1 seul candidat : oui → lie, non → re-precise
  if (candidates.length === 1) {
    if (isYes) { await finalizeLink(from, session, pending.call_id, candidates[0], closer); return true; }
    if (isNo) {
      session.pending_call = { call_id: pending.call_id, candidates: [], summary: pending.summary, created_at: Date.now() };
      await saveSession(from, session);
      await sendTextMessage(from, "OK. Donne le nom exact de l'entreprise (ou « non » pour ne rien lier).").catch(() => {});
      return true;
    }
    return handleSmartReply(from, session, pending, t, closer);
  }

  // Plusieurs candidats : numero → lie, non → re-precise
  if (candidates.length > 1) {
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      if (idx >= 0 && idx < candidates.length) { await finalizeLink(from, session, pending.call_id, candidates[idx], closer); return true; }
      await sendTextMessage(from, `Numero invalide. Choisis entre 1 et ${candidates.length}, ou « non ».`).catch(() => {});
      return true;
    }
    if (isNo) {
      session.pending_call = { call_id: pending.call_id, candidates: [], summary: pending.summary, created_at: Date.now() };
      await saveSession(from, session);
      await sendTextMessage(from, "OK. Donne le nom exact de l'entreprise (ou « non » pour ne rien lier).").catch(() => {});
      return true;
    }
    return handleSmartReply(from, session, pending, t, closer);
  }

  // Aucun candidat (ou re-precision demandee) : Arthur tape un nom d'entreprise.
  if (isNo) {
    session.state = 'idle';
    delete session.pending_call;
    await saveSession(from, session);
    await sendTextMessage(from, "OK, j'annule. Le call reste non lie.").catch(() => {});
    return true;
  }
  // « oui » sans candidat : rien a valider — ne JAMAIS le traiter comme un nom d'entreprise.
  if (isYes) {
    await sendTextMessage(from, "Il n'y a pas encore de lead a lier. Donne le nom exact de l'entreprise (ou « non » pour annuler).").catch(() => {});
    return true;
  }
  const match = await matchProspect({ societe: t, lead_evoque: null }, closer);
  if (match.status === 'none') {
    await sendTextMessage(from, `Toujours rien pour « ${t} ». Reessaie un autre nom, ou « non ».`).catch(() => {});
    return true;
  }
  session.pending_call = {
    call_id: pending.call_id,
    candidates: match.matches.map((p) => ({ id: p.id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact })),
    summary: pending.summary,
    created_at: Date.now(),
  };
  await saveSession(from, session);
  // 2-3 candidats → boutons de désambiguïsation, sinon texte historique.
  const { sendConfirmationLead } = require('../snapss/disambiguation');
  await sendConfirmationLead(from, match, pending.summary || '', session.pending_call.created_at);
  return true;
}

module.exports = { handleAppelCommand, handleCallAudio, handleLeadConfirmation };
