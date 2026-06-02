/**
 * calls/feedback.js — Formatte le message WhatsApp final
 */

// Libelles lisibles pour le champ resultat des objections (non_resolu = pas affiche)
const RESULTAT_LABELS = {
  redirection: 'redirection obtenue',
  rappel_fixe: 'rappel fixe',
  convaincu: 'prospect convaincu',
  raccroche: 'prospect a raccroche',
};

/**
 * Formate la duree en mm:ss
 */
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Formatte la section CHIFFRES depuis les metriques deterministes.
 */
function formatMetricsSection(metrics) {
  if (!metrics) return [];
  const lines = [];
  lines.push('CHIFFRES');

  if (metrics.ratio_parole_commercial != null) {
    lines.push(`\u23F1\uFE0F Tu as parle ${metrics.ratio_parole_commercial}% du temps`);
  } else {
    lines.push('\u26A0\uFE0F Ratio indisponible (1 locuteur detecte)');
  }

  if (metrics.debit_commercial_mpm != null) {
    lines.push(`\u{1F5E3}\uFE0F Debit : ${metrics.debit_commercial_mpm} mots/min`);
  }

  if (metrics.nb_silences != null) {
    const maxStr = metrics.duree_silence_max_sec != null ? ` (max ${metrics.duree_silence_max_sec}s)` : '';
    lines.push(`\u{1F507} ${metrics.nb_silences} silences >2s${maxStr}`);
  }

  if (metrics.nb_interruptions_commercial != null) {
    lines.push(`\u2702\uFE0F Tu as coupe le prospect ${metrics.nb_interruptions_commercial} fois`);
  }

  if (metrics.nb_questions_commercial != null) {
    lines.push(`\u2753 ${metrics.nb_questions_commercial} questions posees`);
  }

  return lines;
}

/**
 * Formatte le feedback WhatsApp a partir de l'analyse et des metriques.
 * @param {Object} opts
 * @param {Object|null} opts.analysis - Resultat de analyze.js
 * @param {Object|null} opts.metrics - Resultat de metrics.js
 * @param {number} opts.duration - Duree audio en secondes
 * @param {boolean} opts.diarisation_fiable - Diarisation fiable ou non
 * @param {string} [opts.nom_entreprise] - Nom du prospect si connu
 * @returns {string} Message WhatsApp formate
 */
function formatFeedback({ analysis, metrics, duration, diarisation_fiable, nom_entreprise }) {
  const label = nom_entreprise || 'Prospect';
  const dur = formatDuration(duration);
  const lines = [];

  lines.push(`\u{1F4DE} Appel analyse \u2014 ${label} \u00B7 ${dur}`);

  if (!diarisation_fiable) {
    lines.push('\u26A0\uFE0F Diarisation partielle (1 locuteur detecte)');
  }

  // CHIFFRES
  const metricsLines = formatMetricsSection(metrics);
  if (metricsLines.length > 0) {
    lines.push('');
    lines.push(...metricsLines);
  }

  if (!analysis) {
    lines.push('');
    lines.push('\u26A0\uFE0F Analyse indisponible — transcript enregistre.');
    return lines.join('\n');
  }

  const struct = analysis.structure || {};
  const objections = analysis.objections || [];
  const signaux = analysis.signaux_prospect || {};
  const locam = analysis.locam_eligibilite || {};

  // DEROULE
  lines.push('');
  lines.push('DEROULE');
  if (struct.ordre_etapes && struct.ordre_etapes.length > 0) {
    lines.push(struct.ordre_etapes.join(' \u2192 '));
  }
  if (struct.pitch_prix_timing === 'tot') {
    lines.push('\u{1F4B0} Prix annonce avant decouverte du besoin');
  }
  if (struct.tentative_closing === false) {
    lines.push('\u{1F3AF} Closing : non tente');
  }

  // OBJECTIONS
  lines.push('');
  lines.push('OBJECTIONS');
  if (objections.length === 0) {
    lines.push('Aucune objection detectee');
  } else {
    for (const obj of objections) {
      lines.push(`\u2022 "${obj.objection}" \u2192 ${obj.qualite_reponse}`);
      if (obj.resultat && obj.resultat !== 'non_resolu') {
        lines.push(`  \u21b3 ${RESULTAT_LABELS[obj.resultat] || obj.resultat}`);
      }
    }
  }

  // PROSPECT
  lines.push('');
  lines.push(`PROSPECT : ${signaux.temperature || 'indetermine'}`);
  if (signaux.moments_bascule && signaux.moments_bascule.length > 0) {
    lines.push(signaux.moments_bascule[0]);
  }

  // LOCAM
  lines.push('');
  lines.push(`LOCAM : ${locam.evaluation || 'non_aborde'}`);
  if (locam.indices_positifs && locam.indices_positifs.length > 0) {
    lines.push(locam.indices_positifs[0]);
  }
  if (locam.indices_negatifs && locam.indices_negatifs.length > 0) {
    lines.push(locam.indices_negatifs[0]);
  }

  lines.push('');
  lines.push('\u2014 Faits bruts. Tu tires les conclusions.');

  return lines.join('\n');
}

module.exports = { formatFeedback };
