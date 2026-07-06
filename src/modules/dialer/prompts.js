/**
 * dialer/prompts.js — Prompt d'analyse post-appel + mapping statuts
 */

'use strict';

const STATUTS_APPEL = [
  'vente_conclue',
  'interesse_a_relancer',
  'pas_interesse',
  'rappel_demande',
  'injoignable',
];

// Statut d'appel → statut pipeline SNAPSS (table prospects).
// null = ne pas toucher au statut pipeline (ex : injoignable — le lead reste
// dans sa colonne, seuls dernier_appel_* sont mis à jour).
const STATUT_TO_PIPELINE = {
  vente_conclue: 'GAGNE',
  interesse_a_relancer: 'INTERESSE',
  pas_interesse: 'PAS_INTERESSE',
  rappel_demande: 'APPELER',
  injoignable: null,
};

function buildCallSummaryPrompt(transcript) {
  return `
Tu analyses une transcription d'appel de closing pour Snapss (cartes de fidélité digitales pour commerces).

TRANSCRIPTION (closer / prospect) :
${transcript}

Réponds en JSON strict :
{
  "statut": "vente_conclue" | "interesse_a_relancer" | "pas_interesse" | "rappel_demande" | "injoignable",
  "objections": ["objection 1", "objection 2"],
  "resume": "2-3 phrases max",
  "prochaine_action": "action précise avec délai suggéré",
  "date_rappel_suggeree": "YYYY-MM-DD ou null"
}
  `.trim();
}

module.exports = { buildCallSummaryPrompt, STATUTS_APPEL, STATUT_TO_PIPELINE };
