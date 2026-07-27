/**
 * snapss/liens.js — Envoi rapide d'un lien Snapss au closer (2026-07-27).
 *
 * Trois portes d'entrée, même liste :
 *  - bouton « 🔗 Lien » du sous-menu Autre du sprint (tunnel.js) ;
 *  - commande texte « lien » / « liens », pendant OU hors sprint (routes.js) ;
 *  - sélection dans la liste (list_reply, routes.js) → le bot renvoie UNIQUEMENT l'URL
 *    (ou le code promo) brute, prête à copier-coller vers le prospect.
 *
 * AUCUN état de session : envoyer un lien ne touche jamais au sprint en cours (le lead
 * courant reste le même, Répondu/NRP/Autre restent cliquables au-dessus).
 * Source unique des liens : src/data/snapss-links.js (jamais de lien en dur ici).
 */

'use strict';

const { sendTextMessage, sendListMessage } = require('../whatsapp/client');
const { LIENS_SECTIONS, LIEN_BY_ID } = require('../../data/snapss-links');

// « lien » / « liens » seuls (ponctuation tolérée) — un message plus riche (« c'est quoi le
// lien essai 7j ») n'est PAS capté ici : il part à l'agent qui répond avec l'URL du prompt.
const LIEN_CMD_RE = /^\s*liens?\s*[!.?…]*\s*$/i;

/** Valeur brute (URL ou code promo) pour un id de ligne, ou null si inconnu. */
function lienPourId(id) {
  const l = LIEN_BY_ID[String(id || '')];
  return l ? l.value : null;
}

/**
 * Envoie la liste interactive des liens. Si l'envoi liste échoue (API), repli en texte
 * simple listant tous les liens — le closer n'est jamais bloqué.
 */
async function sendLienList(from) {
  try {
    await sendListMessage(from, 'Quel lien tu veux envoyer à ton prospect ?', 'Choisir un lien', LIENS_SECTIONS);
  } catch (e) {
    console.warn('[liens] envoi liste KO, repli texte:', e.message);
    const lignes = [];
    for (const s of LIENS_SECTIONS) {
      lignes.push(`— ${s.title} —`);
      for (const r of s.rows) lignes.push(`${r.title} : ${r.value}`);
    }
    await sendTextMessage(from, lignes.join('\n')).catch(() => {});
  }
}

/**
 * Commande texte « lien »/« liens » (routes.js, avant le tunnel : marche pendant un sprint,
 * une attente de vocal, ou au repos). @returns {Promise<boolean>} true si consommé.
 */
async function handleLienText(from, text) {
  if (!LIEN_CMD_RE.test(String(text || ''))) return false;
  await sendLienList(from);
  return true;
}

/**
 * Sélection d'une ligne de la liste (list_reply). Renvoie UNIQUEMENT la valeur brute
 * (URL ou code promo) — aucun texte autour, prêt à copier-coller.
 * @returns {Promise<boolean>} true si l'id était un lien connu de ce module
 */
async function handleLienListReply(from, listReplyId) {
  if (!/^lien_/.test(String(listReplyId || ''))) return false;
  const valeur = lienPourId(listReplyId);
  if (!valeur) {
    await sendTextMessage(from, 'Lien inconnu (liste périmée ?). Retape « lien ».').catch(() => {});
    return true;
  }
  await sendTextMessage(from, valeur).catch(() => {});
  return true;
}

module.exports = { sendLienList, handleLienText, handleLienListReply, lienPourId, LIEN_CMD_RE };
