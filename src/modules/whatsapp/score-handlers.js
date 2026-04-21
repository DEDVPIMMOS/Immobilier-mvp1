/**
 * score-handlers.js — Handler boutons scoring WhatsApp
 * Extrait de flows.js pour rester sous 400 lignes
 */

const { sendTextMessage } = require('./client');
const { supabase } = require('../../shared/supabase');

/**
 * Gère le clic sur un bouton de scoring (score_X_dossierId)
 */
async function handleScoreButton(from, buttonId, session) {
  const parts = buttonId.split('_');
  const score = parseInt(parts[1], 10);
  const dossierId = parts.slice(2).join('_');
  if (isNaN(score) || !dossierId) throw new Error('Bouton scoring invalide: ' + buttonId);

  const { data: dossier, error: searchErr } = await supabase.from('dossiers_ab').select('id, acquereur_id').eq('id', dossierId).maybeSingle();
  if (searchErr) throw new Error('Erreur recherche dossier: ' + searchErr.message);
  if (!dossier) throw new Error('Dossier AB introuvable: ' + dossierId);

  const statut = score >= 8 ? 'chaud' : score >= 4 ? 'tiede' : 'froid';
  const { error: errUpd1 } = await supabase.from('dossiers_ab').update({ intention_score: score, statut }).eq('id', dossier.id);
  if (errUpd1) console.error('[SCORE] ✗ update dossier_ab score:', errUpd1.message);
  const { error: errUpd2 } = await supabase.from('acquereurs').update({ intention_score: score, statut_suivi: statut }).eq('id', dossier.acquereur_id);
  if (errUpd2) console.error('[SCORE] ✗ update acquereur score:', errUpd2.message);

  // Traçage pour correction éventuelle ("j'ai pas fait exprès")
  if (session) {
    session.lastScoreAt = Date.now();
    session.lastScoreDossierId = dossier.id;
  }

  const labels = { 9: '💥 Coup de cœur', 6: '👍 Intéressé', 3: '😐 Poli / Perdu' };
  const label = labels[score] || `Score ${score}`;
  console.log(`[WhatsApp] ✓ Score ${score}/10 enregistré pour dossier ${dossier.id}`);
  await sendTextMessage(from, `Score enregistré : ${label} — ${score}/10`).catch(() => {});
}

module.exports = { handleScoreButton };
