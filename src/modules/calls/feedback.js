/**
 * calls/feedback.js — Formatte le message WhatsApp renvoyé à Arthur après analyse d'un vocal post-call Snapss.
 * Reflète le JSON Snapss (CONTEXT §5). Mode propose-puis-confirme : Immos PROPOSE, Arthur valide.
 * Aucune écriture CRM ici.
 */

// Libellés FR des codes de freins (CONTEXT §3) — pour l'affichage à Arthur.
const FRUSTRATION_LABELS = {
  paper_card: 'carte fidélité papier dépassée',
  no_loyalty: 'aucun programme de fidélité',
  no_return: 'clients qui ne reviennent pas',
  promos_no_impact: 'promos sans impact',
  no_communication: 'ne communique pas avec ses clients',
};

const OFFRE_LABELS = {
  app_complete: 'app + cartes',
  lite: 'lite (sans app)',
  indetermine: 'à préciser',
};

/**
 * Formate la durée en mm:ss.
 */
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Construit le message WhatsApp à partir de l'analyse Snapss validée.
 * @param {Object} opts
 * @param {Object|null} opts.analysis - JSON validé de analyze.js (schéma §5)
 * @param {number} [opts.duration] - durée du vocal en secondes
 * @returns {string} message WhatsApp (français, simple)
 */
function formatFeedback({ analysis, duration }) {
  const lines = [];
  const dur = formatDuration(duration);

  if (!analysis) {
    lines.push('⚠️ Analyse indisponible — vocal enregistré, réessaie.');
    return lines.join('\n');
  }

  const lead = analysis.lead_evoque || analysis.societe || 'Prospect';
  lines.push(`\u{1F4DE} ${lead} · ${dur}`);
  lines.push('');

  // Statut proposé (à confirmer — l'écriture CRM viendra ensuite)
  lines.push(`Statut proposé : ${analysis.statut_detecte || '—'}`);
  lines.push(`Température : ${analysis.temperature || 'indetermine'}`);

  // Freins (libellés FR)
  if (analysis.freins_detectes && analysis.freins_detectes.length > 0) {
    const labels = analysis.freins_detectes.map((c) => FRUSTRATION_LABELS[c] || c);
    lines.push(`Freins : ${labels.join(', ')}`);
  }

  // Besoin / offre
  if (analysis.taille_besoin && analysis.taille_besoin !== 'indetermine') {
    const offre = OFFRE_LABELS[analysis.offre_suggeree] || analysis.offre_suggeree;
    lines.push(`Besoin : ${analysis.taille_besoin} → offre ${offre}`);
  }

  // Prochaine action
  if (analysis.next_action) {
    const date = analysis.next_action_date ? ` (${analysis.next_action_date})` : '';
    lines.push(`Prochaine action : ${analysis.next_action}${date}`);
  }

  // Message à rédiger
  if (analysis.message_a_rediger && analysis.message_a_rediger !== 'aucun') {
    lines.push(`✍️ Message à rédiger : ${analysis.message_a_rediger}`);
  }

  // Résumé factuel
  if (analysis.resume_factuel) {
    lines.push('');
    lines.push(analysis.resume_factuel);
  }

  lines.push('');
  lines.push('— Tu valides avant que j\'écrive dans le CRM.');

  return lines.join('\n');
}

module.exports = { formatFeedback };
