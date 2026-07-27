/**
 * snapss/disambiguation.js — Désambiguïsation de lead par boutons WhatsApp (2026-07-27).
 *
 * Quand un matching renvoie PLUSIEURS candidats : 2-3 → message à boutons (1 bouton = 1 lead,
 * ids `agdis_<rang>_<jeton>`), 4+ → liste numérotée (le closer répond par le numéro). Trois
 * flux porteurs de candidats, le clic reprend l'action EN COURS avec le lead choisi :
 *  - attente_confirmation_lead (CR vocal, calls-handler) → rejoue handleLeadConfirmation(n)
 *    (liaison du call + écriture CRM, chaîne existante inchangée) ;
 *  - attente_redaction (recap/promo, redaction-command) → rejoue handleRedactionReply(n)
 *    (génération du brouillon, chaîne existante inchangée) ;
 *  - agent_disambiguate (outils de l'agent) → reprise DÉTERMINISTE avec le lead choisi :
 *    fiche_lead → fiche envoyée directement · mettre_a_jour_crm → proposition re-armée
 *    (toujours confirmée par oui/non ensuite) · chercher_lead (conseil/question) → l'agent
 *    est relancé avec la question d'origine + la fiche du lead choisi en contexte.
 *
 * Le jeton (`created_at` en base36) lie chaque bouton à SA liste : un clic sur une vieille
 * liste ne pioche jamais dans une liste plus récente. TTL 10 min sur l'état agent.
 */

'use strict';

const { sendTextMessage, sendQuickReplyButtons } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');

const TTL_MS = 10 * 60 * 1000;
const NO_RE = /^\s*(non|nan|no|annule[rz]?|laisse|stop)\s*[!.]*\s*$/i;
const MAX_CANDIDATS = 8;

// Verrou anti double-clic (même mécanique que le tunnel) : deux webhooks du même bouton
// avant le premier saveSession relanceraient l'action deux fois.
const _btnInFlight = new Set();

/** Étiquette d'un candidat : "Food and Shop (Ali)". Lead sans entreprise → contact. */
function candLabel(p) {
  if (!p.nom_entreprise) return p.nom_contact || '(lead sans nom)';
  return p.nom_contact ? `${p.nom_entreprise} (${p.nom_contact})` : p.nom_entreprise;
}

/** Titre de bouton WhatsApp : 20 caractères max (limite Meta). */
function btnTitle(label) {
  const s = String(label);
  return s.length <= 20 ? s : `${s.slice(0, 19)}…`;
}

function tokenOf(createdAt) {
  return Number(createdAt || 0).toString(36);
}

/**
 * Envoie le choix au closer : 2-3 candidats → boutons, sinon liste numérotée.
 * `createdAt` DOIT être le created_at du pending porteur des candidats (jeton anti-périmé).
 */
async function sendCandidatesChoice(from, bodyText, candidates, createdAt) {
  const list = candidates || [];
  if (list.length >= 2 && list.length <= 3) {
    const buttons = list.map((p, i) => ({ id: `agdis_${i + 1}_${tokenOf(createdAt)}`, title: btnTitle(candLabel(p)) }));
    await sendQuickReplyButtons(from, bodyText, buttons).catch(() => {});
    return;
  }
  const lignes = list.map((p, i) => `${i + 1}. ${candLabel(p)}`).join('\n');
  await sendTextMessage(from, `${bodyText}\n${lignes}\nRéponds par le numéro (1-${list.length}), ou « non ».`).catch(() => {});
}

/**
 * Confirmation de lead du chemin CR vocal : 2-3 candidats → boutons, sinon le message texte
 * historique (buildConfirmationMessage). Le clic rejoue handleLeadConfirmation(n) — la réponse
 * au numéro et le « non » texte continuent de marcher exactement comme avant.
 */
async function sendConfirmationLead(from, match, summary, createdAt) {
  if (match && match.status === 'multiple' && match.matches.length >= 2 && match.matches.length <= 3) {
    const body = `Plusieurs leads possibles pour « ${match.target} »${summary ? ` — ${summary}` : ''} : lequel ?\n(ou réponds « non »)`;
    await sendCandidatesChoice(from, body, match.matches, createdAt);
    return;
  }
  const { buildConfirmationMessage } = require('./matching');
  await sendTextMessage(from, buildConfirmationMessage(match, summary)).catch(() => {});
}

/**
 * Arme l'état agent_disambiguate (outils de l'agent : chercher_lead / fiche_lead /
 * mettre_a_jour_crm) et envoie le choix. L'action reprend au clic (ou numéro) via
 * resumeWithChoice. AUCUNE écriture ici.
 * @param {{action:string, cible:string, user_text?:string, args?:Object, candidates:Array}} p
 */
async function armAgentDisambiguation(from, p) {
  const session = await getSession(from);
  const createdAt = Date.now();
  session.state = 'agent_disambiguate';
  session.agent_disambiguate = {
    action: p.action,
    cible: String(p.cible || ''),
    user_text: p.user_text || null,
    args: p.args || null,
    candidates: (p.candidates || []).slice(0, MAX_CANDIDATS).map((c) => ({
      id: c.id, snapss_id: c.snapss_id, nom_entreprise: c.nom_entreprise, nom_contact: c.nom_contact,
    })),
    created_at: createdAt,
  };
  await saveSession(from, session);
  await sendCandidatesChoice(from, `Plusieurs leads possibles pour « ${session.agent_disambiguate.cible} » : lequel ?`, session.agent_disambiguate.candidates, createdAt);
}

/**
 * Clic sur un bouton agdis_<n>_<jeton> : route vers le flux porteur des candidats.
 * Jeton ≠ pending courant → bouton périmé, rien n'est fait.
 */
async function handleDisambiguationButton(from, buttonId) {
  const m = String(buttonId).match(/^agdis_(\d{1,2})_([a-z0-9]+)$/);
  if (!m) return;
  if (_btnInFlight.has(from)) { console.warn('[disambiguation] clic ignoré (déjà en cours):', from); return; }
  _btnInFlight.add(from);
  try {
    const n = parseInt(m[1], 10);
    const jeton = m[2];
    const session = await getSession(from);
    const stale = () => sendTextMessage(from, 'Ce choix n\'est plus actif (liste périmée). Reformule ta demande.').catch(() => {});

    if (session.state === 'attente_confirmation_lead' && session.pending_call) {
      if (tokenOf(session.pending_call.created_at) !== jeton) return await stale();
      const { handleLeadConfirmation } = require('../whatsapp/calls-handler');
      await handleLeadConfirmation(from, String(n));
      return;
    }
    if (session.state === 'attente_redaction' && session.pending_redaction) {
      if (tokenOf(session.pending_redaction.created_at) !== jeton) return await stale();
      const { handleRedactionReply } = require('./redaction-command');
      await handleRedactionReply(from, String(n));
      return;
    }
    if (session.state === 'agent_disambiguate' && session.agent_disambiguate) {
      if (tokenOf(session.agent_disambiguate.created_at) !== jeton) return await stale();
      await resumeWithChoice(from, session, n);
      return;
    }
    await stale();
  } finally {
    _btnInFlight.delete(from);
  }
}

/**
 * Réponse TEXTE pendant agent_disambiguate : numéro → reprise, « non » → annulation,
 * autre chose → question abandonnée (comme agent_confirm_crm) et le message suit son cours
 * normal (return false → routing agent). Les états attente_confirmation_lead et
 * attente_redaction gardent leurs handlers texte historiques (rien à faire ici).
 * @returns {Promise<boolean>} true si consommé
 */
async function handleDisambiguationReply(from, text) {
  const session = await getSession(from);
  if (session.state !== 'agent_disambiguate' || !session.agent_disambiguate) return false;
  const pending = session.agent_disambiguate;
  const t = String(text || '').trim();

  const abandonner = async () => {
    session.state = 'idle';
    delete session.agent_disambiguate;
    await saveSession(from, session);
  };

  if (!pending.created_at || Date.now() - pending.created_at > TTL_MS) {
    await abandonner();
    return false; // périmé → le message suit le routing normal
  }
  const num = t.match(/^\s*(\d{1,2})\s*$/);
  if (num) {
    const n = parseInt(num[1], 10);
    if (n >= 1 && n <= pending.candidates.length) { await resumeWithChoice(from, session, n); return true; }
    await sendTextMessage(from, `Numéro invalide. Choisis entre 1 et ${pending.candidates.length}, ou « non ».`).catch(() => {});
    return true;
  }
  if (NO_RE.test(t)) {
    await abandonner();
    await sendTextMessage(from, 'OK, j\'annule. Reprécise le nom du lead si tu veux.').catch(() => {});
    return true;
  }
  // Le closer est passé à autre chose → on abandonne la question, le message suit son cours.
  await abandonner();
  return false;
}

/** Reprend l'action armée (agent_disambiguate) avec le candidat n (1-based). */
async function resumeWithChoice(from, session, n) {
  const pending = session.agent_disambiguate;
  const chosen = pending && pending.candidates && pending.candidates[n - 1];
  session.state = 'idle';
  delete session.agent_disambiguate;
  await saveSession(from, session);
  if (!chosen) { await sendTextMessage(from, 'Choix invalide, reformule ta demande.').catch(() => {}); return; }

  const { resolveCloser, UNKNOWN_MSG } = require('./closers');
  const { closer } = await resolveCloser(from);
  if (!closer) { await sendTextMessage(from, UNKNOWN_MSG).catch(() => {}); return; }

  try {
    if (pending.action === 'fiche_lead') {
      const { loadFicheComplete, formatFiche } = require('./agent-tools');
      const fiche = await loadFicheComplete(chosen.id, closer);
      await sendTextMessage(from, fiche ? formatFiche(fiche) : '⚠️ Fiche illisible (base). Réessaie.').catch(() => {});
      return;
    }
    if (pending.action === 'mettre_a_jour_crm') {
      // Re-arme la proposition CRM sur le lead choisi : le closer devra ENCORE confirmer
      // par oui/non (garde-fou côté code inchangé), rien n'est écrit ici.
      const { proposerEcritureCrm } = require('./agent-tools');
      const out = await proposerEcritureCrm(from, { ...(pending.args || {}), lead_id: chosen.id }, closer);
      if (out && out.toLLM) {
        console.warn('[disambiguation] proposition CRM KO:', out.toLLM);
        await sendTextMessage(from, '⚠️ Impossible de préparer cette écriture CRM — rien n\'a été écrit. Redemande-moi.').catch(() => {});
      }
      return;
    }
    // chercher_lead (défaut) : relance l'agent avec la question d'origine + la fiche choisie.
    const { loadFicheComplete } = require('./agent-tools');
    const fiche = await loadFicheComplete(chosen.id, closer);
    if (!fiche) { await sendTextMessage(from, '⚠️ Fiche illisible (base). Réessaie.').catch(() => {}); return; }
    const { resumeAgentWithFiche } = require('./agent');
    await resumeAgentWithFiche(from, pending.user_text || candLabel(chosen), fiche);
  } catch (e) {
    console.error('[disambiguation] reprise KO:', e.message);
    await sendTextMessage(from, '⚠️ La reprise de l\'action a échoué (voir logs). Reformule ta demande.').catch(() => {});
  }
}

module.exports = {
  sendCandidatesChoice, sendConfirmationLead, armAgentDisambiguation,
  handleDisambiguationButton, handleDisambiguationReply, candLabel, btnTitle, tokenOf,
};
