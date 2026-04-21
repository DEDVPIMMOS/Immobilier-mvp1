/**
 * matchmaker/matcher.js — Orchestrateur : charge acquéreurs, score, filtre.
 * Retourne deux buckets { fort (>=70), moyen (50-69) } triés par score desc.
 */

const { supabase } = require('../../shared/supabase');
const { scoreMatch } = require('./scorer');

const STATUTS_EXCLUS = ['perdu', 'compromis', 'achete', 'achetee', 'archive'];

async function loadAcquereursForAgent(agentId) {
  if (!supabase) return [];
  let q = supabase.from('acquereurs')
    .select('id, nom, telephone, email, prix_ideal, prix_max, intention_score, statut_suivi, dealbreakers, objections, points_forts, profil_social, date_prochaine_relance, agent_id')
    .not('prix_max', 'is', null);
  if (agentId) q = q.eq('agent_id', agentId);
  const { data, error } = await q.limit(500);
  if (error) { console.error('[matcher] loadAcquereurs:', error.message); return []; }
  return (data || []).filter(a => !STATUTS_EXCLUS.includes(String(a.statut_suivi || '').toLowerCase()));
}

/** Retourne un Set d'acquereur_id ayant au moins un timeline_events type='offre'. */
async function loadOffrantsSet(acqIds) {
  if (!supabase || acqIds.length === 0) return new Set();
  const { data, error } = await supabase.from('timeline_events')
    .select('acquereur_id')
    .eq('type', 'offre')
    .in('acquereur_id', acqIds);
  if (error) { console.warn('[matcher] loadOffrants:', error.message); return new Set(); }
  return new Set((data || []).map(r => r.acquereur_id).filter(Boolean));
}

/**
 * Matche un bien contre tous les acquéreurs actifs de l'agent.
 * @param {Object} bien - { id, prix, nb_pieces, adresse, description }
 * @param {string|null} agentId
 * @returns {Promise<{ fort: Array, moyen: Array }>}
 */
async function findMatchesForBien(bien, agentId = null) {
  if (!bien) return { fort: [], moyen: [] };
  const acqs = await loadAcquereursForAgent(agentId);
  if (acqs.length === 0) return { fort: [], moyen: [] };

  const offrants = await loadOffrantsSet(acqs.map(a => a.id));

  const scored = acqs.map(acq => {
    const res = scoreMatch(bien, acq, { aOffert: offrants.has(acq.id) });
    return { acq, score: res.score, eliminatoire: res.eliminatoire, detail: res.detail };
  });

  const gardes = scored
    .filter(r => !r.eliminatoire && r.score >= 50)
    .sort((a, b) => b.score - a.score);

  return {
    fort: gardes.filter(r => r.score >= 70),
    moyen: gardes.filter(r => r.score >= 50 && r.score < 70),
  };
}

/**
 * Matche un bien par adresse (recherche floue ilike). Utilisé par la commande /match.
 */
async function findMatchesForBienByAdresse(adresse, agentId = null) {
  if (!supabase || !adresse) return null;
  let q = supabase.from('biens').select('id, adresse, prix, nb_pieces, description').ilike('adresse', `%${adresse.trim()}%`).limit(1);
  if (agentId) q = q.eq('agent_id', agentId);
  const { data } = await q;
  const bien = data?.[0];
  if (!bien) return null;
  const matches = await findMatchesForBien(bien, agentId);
  return { bien, ...matches };
}

/** Scan cron : retourne les matchs 50-69 des biens créés sur les dernières N heures. */
async function findMoyenMatchesForRecentBiens(hoursBack = 24, agentId = null) {
  if (!supabase) return [];
  const cutoff = new Date(Date.now() - hoursBack * 3600000).toISOString();
  let q = supabase.from('biens').select('id, adresse, prix, nb_pieces, description, created_at')
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false });
  if (agentId) q = q.eq('agent_id', agentId);
  const { data: biens } = await q;
  if (!biens || biens.length === 0) return [];

  const out = [];
  for (const bien of biens) {
    const { moyen } = await findMatchesForBien(bien, agentId);
    if (moyen.length) out.push({ bien, matchs: moyen });
  }
  return out;
}

module.exports = { findMatchesForBien, findMatchesForBienByAdresse, findMoyenMatchesForRecentBiens };
