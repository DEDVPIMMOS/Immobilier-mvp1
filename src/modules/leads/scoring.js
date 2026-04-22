/**
 * scoring.js — Calcul score TIÈDE/CHAUD/FROID pour un lead entrant
 *
 * Heuristique légère (pas d'IA) appliquée sur les champs extraits :
 *   budget_estime, nb_visites_deja, financement, frein_principal, maturite
 *
 * Score final : 0..10 → dérive statut via scoring/score.js existant.
 */

const { deriveStatutFromScore } = require('../scoring/score');

/**
 * @param {Object} fiche - lead parsé
 * @returns {{ score: number, statut: 'chaud'|'tiede'|'froid', label: 'CHAUD'|'TIÈDE'|'FROID', raisons: string[] }}
 */
function scoreLead(fiche = {}) {
  let score = 5;
  const raisons = [];

  const financement = String(fiche.financement || '').toLowerCase();
  if (financement === 'pret_accord' || financement === 'accord' || financement === 'cash') {
    score += 2; raisons.push('financement bouclé');
  } else if (financement === 'en_cours' || financement === 'simulation') {
    score += 1; raisons.push('financement en cours');
  } else if (financement === 'pas_commence' || financement === 'aucun') {
    score -= 2; raisons.push('pas de financement');
  }

  const maturite = String(fiche.maturite || '').toLowerCase();
  if (maturite === 'decide' || maturite === 'a_visite' || maturite === 'pret_offre') {
    score += 2; raisons.push('maturité avancée');
  } else if (maturite === 'exploration' || maturite === 'debut') {
    score -= 1;
  }

  const visites = Number(fiche.nb_visites_deja);
  if (Number.isFinite(visites)) {
    if (visites >= 5) { score += 2; raisons.push(`${visites} visites déjà`); }
    else if (visites >= 3) { score += 1; raisons.push(`${visites} visites déjà`); }
    else if (visites === 0) { score -= 1; }
  }

  if (fiche.frein_principal && String(fiche.frein_principal).trim()) {
    score -= 1; raisons.push(`frein: ${fiche.frein_principal}`);
  }

  if (fiche.budget_estime && fiche.budget_estime >= 500000) {
    score += 1; raisons.push('budget conséquent');
  }

  score = Math.max(0, Math.min(10, score));
  const statut = deriveStatutFromScore(score);
  const label = statut === 'chaud' ? 'CHAUD' : statut === 'tiede' ? 'TIÈDE' : 'FROID';

  return { score, statut, label, raisons };
}

module.exports = { scoreLead };
