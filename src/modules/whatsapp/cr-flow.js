/** CR Flow — génération de CR post-visite (scoring → pipeline → persist) */

const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { generateStructuredReports } = require('../pipeline/pipeline');
const { saveSession } = require('./session-store');

const PRESCORE_BUTTONS = [
  { id: 'prescore_9', title: '🎯 Coup de cœur' },
  { id: 'prescore_6', title: '👍 Intéressé' },
  { id: 'prescore_3', title: '😐 Pas convaincu' },
];

/**
 * Étape 1 : transcription reçue → demander le ressenti AVANT de générer le CR.
 */
async function handlePostVisitCR(from, transcription) {
  const { getSession } = require('./flows');
  const session = await getSession(from);
  session.lastTranscription = transcription;
  session.pendingCR = { transcription, timestamp: Date.now() };
  session.state = 'attente_score_pre_cr';
  await saveSession(from, session);

  console.log(`[WhatsApp] 🎯 CR en attente de scoring (${transcription.length} chars)`);
  await sendQuickReplyButtons(from, 'Quel est ton ressenti sur cet acquéreur ?', PRESCORE_BUTTONS).catch((e) => console.error('[WhatsApp] ✗ Envoi boutons pre-scoring:', e.message));
}

/**
 * Étape 2 : l'agent a cliqué un bouton prescore_X → générer le CR avec le ton adapté.
 */
async function continueCrGeneration(from, session, score) {
  const pending = session.pendingCR;
  if (!pending?.transcription) {
    await sendTextMessage(from, "Je n'ai plus la transcription. Renvoie-moi ton vocal.").catch(() => {});
    session.state = 'idle';
    session.pendingCR = null;
    await saveSession(from, session);
    return;
  }

  const transcription = pending.transcription;
  const ressenti = score >= 8 ? 'coup_de_coeur' : score >= 5 ? 'interesse' : score >= 2 ? 'pas_convaincu' : 'perdu';

  session.state = 'generation_cr';
  session.preScore = score;
  session.preScoreRessenti = ressenti;
  await saveSession(from, session);
  console.log(`[WhatsApp] 🤖 Génération CR avec ressenti=${ressenti} (score ${score})`);
  await sendTextMessage(from, 'Je rédige.').catch(() => {});

  const meta = { ressenti_agent: ressenti };
  if (session.adresse) meta.adresse = session.adresse;
  if (session.nomAcquereur) meta.nom_acquereur = session.nomAcquereur;
  if (session.nomProprietaire) meta.nom_proprietaire = session.nomProprietaire;
  const hasContext = !!(meta.adresse || meta.nom_acquereur || meta.nom_proprietaire);

  let result;
  const t0 = Date.now();
  try {
    result = await generateStructuredReports(transcription, '', meta);
    console.log(`[WhatsApp] ⏱️ CR généré en ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.error(`[WhatsApp] ❌ CR generation échoué (${((Date.now() - t0) / 1000).toFixed(1)}s):`, err.message);
    session.state = 'idle'; session.pendingCR = null;
    await saveSession(from, session);
    await sendTextMessage(from, "Je rame. Réessaie dans quelques instants.").catch(() => {});
    return;
  }

  const crVendeur = result.compte_rendu_vendeur || 'CR non généré.';
  const crInterne = result.compte_rendu_interne || 'Notes non générées.';
  session.lastCrVendeur = crVendeur;
  session.lastCrInterne = crInterne;
  session.structuredOutput = result;
  console.log(`[WhatsApp] ✓ CR généré — vendeur: ${crVendeur.length}c, interne: ${crInterne.length}c`);

  const PLACEHOLDER_RE = /\[(nom du propri[ée]taire|nom de l'acqu[ée]reur|nom de l'acheteur|adresse|bien|prix|surface|propri[ée]taire|acqu[ée]reur|\.{2,})\]/i;
  if (PLACEHOLDER_RE.test(crVendeur) || PLACEHOLDER_RE.test(crInterne)) {
    console.warn('[WhatsApp] ⚠️ CR contient des placeholders');
    session.state = 'idle'; session.pendingCR = null;
    await saveSession(from, session);
    await sendTextMessage(from, "Il me manque des détails — adresse, nom de l'acquéreur, tes impressions. Raconte-moi la visite.").catch(() => {});
    return;
  }

  await sendTextMessage(from, '📋 *CR Propriétaire :*\n\n' + crVendeur).catch(() => {});
  await sendQuickReplyButtons(from, '—', [
    { id: 'send_to_owner', title: 'Envoyer au proprio' },
    { id: 'regenerate_cr', title: 'Modifier' },
    { id: 'see_internal', title: 'Notes internes' },
  ]).catch((e) => console.error('[WhatsApp] ✗ Envoi boutons échoué:', e.message));

  const { persistVisitData } = require('./persist');
  let persistSession = session;

  if (!hasContext) {
    const iv = result.identifiants_visite || {};
    const extAdresse = iv.bien_adresse || null;
    const extNom = iv.nom_acquereur || null;
    if (extAdresse && extNom) {
      console.log(`[WhatsApp] 📎 Vocal direct — infos CR: ${extNom} × ${extAdresse}`);
      persistSession = { ...session, adresse: extAdresse, nomAcquereur: extNom };
    } else {
      const missing = [!extAdresse && "l'adresse du bien", !extNom && "le nom de l'acquéreur"].filter(Boolean);
      await sendTextMessage(from, missing.length === 2
        ? "J'ai bien noté le CR. Il me manque juste l'adresse du bien et le nom de l'acquéreur, tu peux me les donner ?"
        : `J'ai bien noté le CR. Il me manque juste ${missing[0]}, tu peux me le donner ?`).catch(() => {});
      return;
    }
  }

  try {
    const ids = await persistVisitData(persistSession);
    if (ids?.needsBienSelection) {
      session.state = 'attente_selection_bien';
      session.pendingBienCandidats = ids.candidats;
      session.pendingCrPersist = persistSession;
      await saveSession(from, session);
      const liste = ids.candidats.map((b, i) => `${i + 1}. ${b.adresse}`).join('\n');
      await sendTextMessage(from, `J'ai plusieurs biens qui correspondent, c'est lequel ?\n${liste}`).catch(() => {});
      return;
    }
    await finalizeCrAfterPersist(from, session, ids);
  } catch (persistErr) {
    console.error('[WhatsApp] ⚠️ Persistance échouée (CR envoyé quand même):', persistErr.message);
  }

  session.adresse = null;
  session.nomAcquereur = null;
  session.nomProprietaire = null;
  await saveSession(from, session);
}

/**
 * Persiste silencieusement le score pré-CR et entre en état post_cr.
 */
async function finalizeCrAfterPersist(from, session, ids) {
  if (!ids) { console.warn('[WhatsApp] ⚠️ persistVisitData retourné undefined'); return; }
  session.lastBienId = ids.bienId || null;
  session.lastAcquereurId = ids.acqId || null;
  session.lastScoreDossierId = ids.dossierAbId || null;

  const score = session.preScore;
  if (typeof score === 'number' && ids.dossierAbId) {
    const statut = score >= 8 ? 'chaud' : score >= 4 ? 'tiede' : 'froid';
    try {
      const { supabase } = require('../../shared/supabase');
      await supabase.from('dossiers_ab').update({ intention_score: score, statut }).eq('id', ids.dossierAbId);
      if (ids.acqId) await supabase.from('acquereurs').update({ intention_score: score, statut_suivi: statut }).eq('id', ids.acqId);
      console.log(`[WhatsApp] ✓ Score pré-CR ${score}/10 persisté`);
    } catch (err) { console.error('[WhatsApp] ✗ Persist score pré-CR:', err.message); }
  }

  session.state = 'post_cr';
  session.lastCR = {
    transcription: session.lastTranscription || '', crVendeur: session.lastCrVendeur || '',
    crInterne: session.lastCrInterne || '', bienId: ids.bienId || null,
    acquereurId: ids.acqId || null, timestamp: Date.now(),
  };
  session.pendingCR = null;
  session.preScore = null;
  session.preScoreRessenti = null;
  await saveSession(from, session);
}

module.exports = { handlePostVisitCR, continueCrGeneration, finalizeCrAfterPersist, PRESCORE_BUTTONS };
