/**
 * snapss/frustrations.js — Frustrations client Snapss : codes API → libellés FR courts.
 *
 * Le champ `frustrations` (GET /leads/:id) est un ARRAY de 0 à 2 codes (jamais une chaîne,
 * jamais « exactement 2 » — cf. CONTEXT §3). Absent de GET /leads (liste) → lu à la demande.
 * Source UNIQUE des libellés d'affichage, partagée par tunnel.js (message de sprint) et
 * assistant.js (fiche) pour un rendu cohérent.
 */

'use strict';

// Codes machine RÉELS de l'API (CONTEXT §3) → libellé FR court pour le closer.
const FRUSTRATION_LABELS = {
  paper_card: 'Carte de fidélité papier',
  no_loyalty: 'Pas de programme de fidélité',
  no_return: 'Clients qui ne reviennent pas',
  promos_no_impact: 'Promos sans impact',
  no_communication: "Peu de com' avec ses clients",
};

/**
 * Codes EXPLOITABLES d'un champ `frustrations` brut : array de chaînes non vides. Tolérant
 * (null/non-array/entrées vides → ignorés). Sert à décider si on affiche ou si on logge un
 * warning « frustrations vides », et à persister une vraie liste de chaînes (jsonb).
 * @returns {string[]}
 */
function frustrationCodes(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((c) => typeof c === 'string' && c.trim());
}

/**
 * Liste de libellés FR courts à partir d'un champ `frustrations` brut. Un code inconnu est
 * conservé tel quel (visibilité plutôt que perte silencieuse). @returns {string[]}
 */
function frustrationLabels(raw) {
  return frustrationCodes(raw).map((c) => FRUSTRATION_LABELS[c] || c);
}

module.exports = { FRUSTRATION_LABELS, frustrationCodes, frustrationLabels };
