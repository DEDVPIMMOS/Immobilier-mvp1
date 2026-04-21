/**
 * utils/date.js
 * Helpers de manipulation de dates pour délais/relances
 * Format ImmOS : "J+2", "J+7" (jours à ajouter)
 */

/**
 * Parse "J+2" / "J+7" en date ISO (jours à ajouter à aujourd'hui).
 * @param {string} delai - Ex: "J+3", "J+7"
 * @returns {string|null} - ISO date ou null
 */
function parseDelaiToDate(delai) {
  if (!delai || typeof delai !== 'string') return null;
  const m = String(delai).trim().match(/^J\+(\d+)$/i);
  if (!m) return null;
  const d = new Date(Date.now() + parseInt(m[1], 10) * 24 * 60 * 60 * 1000);
  return d.toISOString();
}

/**
 * Calcule prochaine date de relance selon délai "J+N"
 * Par défaut J+2 si le format est invalide.
 * @param {string} delai - Format "J+3"
 * @returns {string} - ISO date
 */
function calculateNextDate(delai) {
  const jours = parseInt(String(delai).replace('J+', ''), 10) || 2;
  const date = new Date();
  date.setDate(date.getDate() + jours);
  return date.toISOString();
}

/**
 * Vérifie si une date est dépassée
 * @param {string|Date} date
 * @returns {boolean}
 */
function isOverdue(date) {
  if (!date) return false;
  const d = new Date(date);
  return d < new Date();
}

module.exports = {
  parseDelaiToDate,
  calculateNextDate,
  isOverdue,
};
