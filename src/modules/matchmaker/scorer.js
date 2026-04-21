/**
 * matchmaker/scorer.js — Algo de scoring bien × acquéreur
 * Fonctions pures, zéro side-effect, zéro I/O. Testable isolément.
 *
 * Score total : 0-100 (capé). Seuils : >=70 fort, 50-69 moyen.
 *   Budget       40 + bonus 10 si prix_ideal     (éliminatoire si > prix_max)
 *   Pièces       25 / 15 / 5 selon écart 0 / 1 / 2
 *   Intention    20 / 12 / 5 selon intention_score 8-9 / 5-7 / <5
 *   Dealbreakers éliminatoire (match adresse ou description)
 *   Bonus        10 (CHAUD) + 5 (relance <= J+7)
 */

function scoreBudget(bien, acq) {
  if (!bien.prix || !acq.prix_max) return { score: 0, eliminatoire: false };
  if (bien.prix > acq.prix_max) return { score: 0, eliminatoire: true };
  let score = 40;
  const bonus = acq.prix_ideal && bien.prix <= acq.prix_ideal;
  if (bonus) score += 10;
  return { score, eliminatoire: false, bonus_ideal: !!bonus };
}

function getAcqNbPieces(acq) {
  const ps = acq.profil_social || {};
  if (typeof ps.nb_pieces === 'number' && ps.nb_pieces > 0) return ps.nb_pieces;
  const adultes = Number(ps.nb_adultes) || 0;
  const enfants = Number(ps.nb_enfants) || 0;
  if (adultes || enfants) return adultes + enfants + 1;
  return null;
}

function scorePieces(bien, acq) {
  const acqP = getAcqNbPieces(acq);
  if (!bien.nb_pieces || !acqP) return { score: 0, diff: null };
  const diff = Math.abs(bien.nb_pieces - acqP);
  if (diff === 0) return { score: 25, diff };
  if (diff === 1) return { score: 15, diff };
  if (diff === 2) return { score: 5, diff };
  return { score: 0, diff };
}

function scoreIntention(acq) {
  const is = acq.intention_score;
  if (is == null) return { score: 0, tier: null };
  if (is >= 8) return { score: 20, tier: 'CHAUD' };
  if (is >= 5) return { score: 12, tier: 'Tiède' };
  return { score: 5, tier: 'Froid' };
}

function checkDealbreakers(bien, acq) {
  const dbs = Array.isArray(acq.dealbreakers) ? acq.dealbreakers : [];
  if (dbs.length === 0) return { hit: false, match: null };
  const hay = [bien.adresse, bien.description].filter(Boolean).join(' ').toLowerCase();
  if (!hay) return { hit: false, match: null };
  for (const db of dbs) {
    const needle = String(db).trim().toLowerCase();
    if (needle && hay.includes(needle)) return { hit: true, match: String(db) };
  }
  return { hit: false, match: null };
}

function joursAvantRelance(acq) {
  if (!acq.date_prochaine_relance) return null;
  const ts = new Date(acq.date_prochaine_relance).getTime();
  if (Number.isNaN(ts)) return null;
  return (ts - Date.now()) / 86400000;
}

function scoreBonus(acq, isChaud) {
  let score = 0;
  const labels = [];
  if (isChaud) { score += 10; labels.push('CHAUD'); }
  const j = joursAvantRelance(acq);
  if (j != null && j >= 0 && j <= 7) {
    score += 5;
    labels.push(`Relance J+${Math.max(0, Math.ceil(j))}`);
  }
  return { score, labels };
}

/**
 * @param {Object} bien        - { prix, nb_pieces, adresse, description }
 * @param {Object} acq         - acquéreur Supabase
 * @param {Object} ctx         - { aOffert: bool } — CHAUD dérivé
 * @returns {Object}           - { score, eliminatoire, detail }
 */
function scoreMatch(bien, acq, ctx = {}) {
  const budget = scoreBudget(bien, acq);
  if (budget.eliminatoire) {
    return { score: 0, eliminatoire: 'budget', detail: { budget } };
  }
  const db = checkDealbreakers(bien, acq);
  if (db.hit) {
    return { score: 0, eliminatoire: 'dealbreaker', detail: { dealbreaker: db.match } };
  }
  const pieces = scorePieces(bien, acq);
  const intention = scoreIntention(acq);
  const isChaud = intention.tier === 'CHAUD' || ctx.aOffert === true;
  const bonus = scoreBonus(acq, isChaud);

  const total = budget.score + pieces.score + intention.score + bonus.score;
  return {
    score: Math.min(total, 100),
    eliminatoire: null,
    detail: {
      budget,
      pieces,
      intention,
      bonus,
      chaud: isChaud,
    },
  };
}

module.exports = {
  scoreMatch,
  scoreBudget,
  scorePieces,
  scoreIntention,
  checkDealbreakers,
  scoreBonus,
  getAcqNbPieces,
};
