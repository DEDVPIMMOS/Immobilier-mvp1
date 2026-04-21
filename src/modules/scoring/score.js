/**
 * utils/score.js
 * Calculs de scoring et priorisation acquéreurs
 * Échelle ImmOS : intention_score 0–10
 */

/**
 * Dérive statut depuis intention_score (0–10)
 * @param {number} score
 * @returns {string} - "chaud" | "tiede" | "froid"
 */
function deriveStatutFromScore(score) {
  if (score == null || isNaN(score)) return 'tiede';
  if (score >= 7) return 'chaud';
  if (score >= 4) return 'tiede';
  return 'froid';
}

/**
 * Calcule priorité texte depuis intention_score (0–10)
 * Compatible avec l'existant server.js (retourne string)
 * @param {number} intentionScore
 * @returns {string} - "haute" | "normale" | "basse"
 */
function calculatePriorite(intentionScore) {
  if (intentionScore == null || intentionScore === undefined) return 'normale';
  if (intentionScore >= 7) return 'haute';
  if (intentionScore >= 4) return 'normale';
  return 'basse';
}

/**
 * Plancher de score selon le statut du dossier
 * Les dossiers avancés ne peuvent pas descendre trop bas
 */
const PLANCHER_PAR_STATUT = {
  offre: 7, contre_offre: 7, compromis: 7, acte_final: 7,
  negociation: 5, en_negociation: 5,
  chaud: 3,
};

/**
 * Calcule le score ajusté en fonction de l'inactivité
 * Le score brut (agent) reste intact — le score ajusté est à la volée
 *
 * @param {Object} params
 * @param {number} params.score_brut - Score brut du dossier (0-10)
 * @param {string|null} params.statut - Statut du dossier (chaud, offre, etc.)
 * @param {string|Date|null} params.derniere_activite - Date ISO de la dernière activité
 * @returns {{ score_brut: number, score_ajuste: number, jours_inactif: number, plancher: number, degradation: number }}
 */
function getAdjustedScore({ score_brut, statut, derniere_activite }) {
  const scoreBrut = typeof score_brut === 'number' ? score_brut : 5;
  const plancher = PLANCHER_PAR_STATUT[(statut || '').toLowerCase()] || 1;

  if (!derniere_activite) {
    return { score_brut: scoreBrut, score_ajuste: scoreBrut, jours_inactif: 0, plancher, degradation: 0 };
  }

  const now = Date.now();
  const lastDate = new Date(derniere_activite).getTime();
  if (isNaN(lastDate)) {
    return { score_brut: scoreBrut, score_ajuste: scoreBrut, jours_inactif: 0, plancher, degradation: 0 };
  }

  const joursInactif = Math.floor((now - lastDate) / (24 * 60 * 60 * 1000));

  let degradation = 0;
  if (joursInactif >= 21) degradation = 3;
  else if (joursInactif >= 14) degradation = 2;
  else if (joursInactif >= 7) degradation = 1;

  const scoreAjuste = Math.max(plancher, scoreBrut - degradation);

  return {
    score_brut: scoreBrut,
    score_ajuste: scoreAjuste,
    jours_inactif: joursInactif,
    plancher,
    degradation,
  };
}

module.exports = {
  deriveStatutFromScore,
  calculatePriorite,
  getAdjustedScore,
};
