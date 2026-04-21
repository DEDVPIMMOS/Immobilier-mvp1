/** Handlers corrections post-CR, sélection bien, correction score */

const { sendTextMessage } = require('./client');
const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const errorLogger = require('../../shared/error-logger');

const SCORE_MAP = [
  { re: /coup\s*de\s*c[oœ]eur|coeur|adore|j'adore/i, score: 9 },
  { re: /tr[èe]s\s*int[ée]ress[ée]|int[ée]ress[ée]|curieux/i, score: 6 },
  { re: /poli|pas\s*convaincu|froid|mitigé|moyen/i, score: 3 },
  { re: /perdu|out|lost|plus\s*int[ée]ress[ée]/i, score: 1 },
];

function parseScoreFromText(text) {
  const lower = text.toLowerCase().trim();
  for (const { re, score } of SCORE_MAP) if (re.test(lower)) return score;
  const num = parseInt(lower, 10);
  if (!isNaN(num) && num >= 0 && num <= 10) return num;
  return null;
}

/** Extrait une correction via Groq 8b → { champ, ancien, nouveau } */
async function extractCorrection(text) {
  const prompt = `L'agent corrige une info d'un CR immobilier. Extrait la correction.
Réponds UNIQUEMENT en JSON : { "champ": "adresse|nom_acquereur|nom_proprio|autre", "ancien": string|null, "nouveau": string|null }
Message : "${text.slice(0, 500)}"`;
  try {
    const data = await callGroq(
      [{ role: 'user', content: prompt }],
      { model: MODEL_8B, temperature: 0.1, max_tokens: 150, json: true, module: 'correction' },
    );
    const parsed = JSON.parse(extractContent(data) || '{}');
    return {
      champ: parsed.champ || 'autre',
      ancien: parsed.ancien || null,
      nouveau: parsed.nouveau || null,
    };
  } catch (err) {
    console.warn('[CORRECTION] extract fail:', err.message);
    return { champ: 'autre', ancien: null, nouveau: null };
  }
}

/** Handler intent correction_cr : cherche session.lastBienId/lastAcquereurId, update DB */
async function handleCorrectionCR(from, text, session, handleFreeMessage) {
  if (!session.lastBienId && !session.lastAcquereurId) {
    console.log('[CORRECTION] pas de CR récent → conversation');
    return handleFreeMessage(from, text, session);
  }

  const correction = await extractCorrection(text);
  console.log(`[CORRECTION] champ=${correction.champ} ancien="${correction.ancien}" nouveau="${correction.nouveau}"`);

  if (!correction.nouveau) {
    await sendTextMessage(from, "J'ai pas suivi. Précise ?").catch(() => {});
    return;
  }

  if (correction.champ === 'adresse' && session.lastBienId) {
    const { error } = await supabase.from('biens').update({ adresse: correction.nouveau }).eq('id', session.lastBienId);
    if (error) { errorLogger.log('[CORRECTION]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[CORRECTION] update bien:', error.message); await sendTextMessage(from, 'Erreur lors de la correction.').catch(() => {}); return; }
    await sendTextMessage(from, "Corrigé.").catch(() => {});
    return;
  }

  if ((correction.champ === 'nom_acquereur' || correction.champ === 'nom_proprio') && session.lastAcquereurId) {
    const { error } = await supabase.from('acquereurs').update({ nom: correction.nouveau }).eq('id', session.lastAcquereurId);
    if (error) { errorLogger.log('[CORRECTION]', error instanceof Error ? error : new Error(String(error.message || error))); console.error('[CORRECTION] update acq:', error.message); await sendTextMessage(from, 'Erreur lors de la correction.').catch(() => {}); return; }
    await sendTextMessage(from, "Corrigé.").catch(() => {});
    return;
  }

  await sendTextMessage(from, "J'ai pas identifié ce qu'il faut corriger. Reformule ?").catch(() => {});
}

/** Handler état attente_selection_bien : l'agent choisit parmi les candidats */
async function handleSelectionBien(from, text, session, persistVisitData, afterPersist) {
  const choice = parseInt(text.trim(), 10);
  const candidats = session.pendingBienCandidats || [];
  const pending = session.pendingCrPersist;

  if (isNaN(choice) || choice < 1 || choice > candidats.length) {
    await sendTextMessage(from, `Réponds juste avec le numéro (1 à ${candidats.length}).`).catch(() => {});
    return;
  }

  const chosen = candidats[choice - 1];
  session.state = 'idle';
  session.pendingBienCandidats = null;
  session.pendingCrPersist = null;
  console.log(`[PERSIST] Agent a choisi bien ${chosen.id} (${chosen.adresse})`);

  const ids = await persistVisitData({ ...pending, forceBienId: chosen.id });
  if (afterPersist) await afterPersist(ids);
}

/** Handler état attente_correction_score : l'agent dicte le bon score */
async function handleCorrectionScore(from, text, session) {
  const newScore = parseScoreFromText(text);
  if (newScore === null) {
    await sendTextMessage(from, "Dis-moi juste 'coup de cœur', 'intéressé' ou 'pas convaincu' (ou un chiffre 0-10).").catch(() => {});
    return;
  }
  const dossierId = session.lastScoreDossierId;
  if (!dossierId) {
    session.state = 'idle';
    await sendTextMessage(from, 'Je ne retrouve pas le dossier à corriger.').catch(() => {});
    return;
  }
  const statut = newScore >= 8 ? 'chaud' : newScore >= 4 ? 'tiede' : 'froid';
  const { data: d } = await supabase.from('dossiers_ab').select('acquereur_id').eq('id', dossierId).maybeSingle();
  const { error: errUpd1 } = await supabase.from('dossiers_ab').update({ intention_score: newScore, statut }).eq('id', dossierId);
  if (errUpd1) console.error('[CORRECTION] ✗ update dossier_ab score:', errUpd1.message);
  if (d?.acquereur_id) { const { error: errUpd2 } = await supabase.from('acquereurs').update({ intention_score: newScore, statut_suivi: statut }).eq('id', d.acquereur_id); if (errUpd2) console.error('[CORRECTION] ✗ update acquereur score:', errUpd2.message); }
  session.state = 'idle';
  session.lastScoreAt = null;
  session.lastScoreDossierId = null;
  console.log(`[CORRECTION] Score corrigé: ${newScore}/10 pour dossier ${dossierId}`);
  await sendTextMessage(from, "Score corrigé.").catch(() => {});
}

module.exports = {
  handleCorrectionCR,
  handleSelectionBien,
  handleCorrectionScore,
  parseScoreFromText,
};
