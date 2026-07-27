/** Dispatcher boutons WhatsApp — extrait de flows.js */

const { sendTextMessage } = require('./client');
const { handleRelanceButton } = require('./scheduler');
const { handleCrVendeurButton } = require('./cr-vendeur-handlers');
const { handleNotifButton } = require('./notif-handlers');
const { handleScoreButton } = require('./score-handlers');
const { handleProgrammerRelance, handleVoirCRComplet, sendDossierSummary } = require('./query');

const SIMPLE = {
  send_to_owner: "CR copié. À toi.",
  start_nouvelle_visite: "Je t'écoute, raconte.",
  ask_dossier: "Donne-moi un nom, je te sors le dossier.",
};

async function handleButtonReply(from, buttonId) {
  // Lazy require pour éviter cycle avec flows.js
  const { getSession, handlePostVisitCR } = require('./flows');
  const session = await getSession(from);
  console.log(`[WhatsApp] 🔘 Bouton "${buttonId}" cliqué par ${from}`);

  if (SIMPLE[buttonId]) {
    await sendTextMessage(from, SIMPLE[buttonId]).catch(() => {});
    return;
  }

  if (buttonId === 'regenerate_cr') {
    if (!session.lastCrVendeur) { await sendTextMessage(from, "Pas de CR en mémoire. Renvoie-moi un vocal.").catch(() => {}); return; }
    // Entrer en post_cr si pas déjà — l'agent va dicter l'instruction de modification
    if (session.state !== 'post_cr') {
      session.state = 'post_cr';
      session.lastCR = session.lastCR || {
        transcription: session.lastTranscription || '',
        crVendeur: session.lastCrVendeur,
        crInterne: session.lastCrInterne || '',
        bienId: session.lastBienId || null,
        acquereurId: session.lastAcquereurId || null,
        timestamp: Date.now(),
      };
    } else {
      session.lastCR = { ...session.lastCR, timestamp: Date.now() };
    }
    session.modificationExplicite = true;
    await sendTextMessage(from, "Qu'est-ce que tu veux changer ? Le ton, une phrase, un détail ?").catch(() => {});
    return;
  }

  if (buttonId === 'see_internal') {
    if (!session.lastCrInterne) { await sendTextMessage(from, "Pas de notes internes en mémoire.").catch(() => {}); return; }
    await sendTextMessage(from, '📝 *Notes internes :*\n\n' + session.lastCrInterne).catch(() => {});
    return;
  }

  if (buttonId === 'programmer_relance') { await handleProgrammerRelance(from, session); return; }
  if (buttonId === 'voir_cr_complet') { await handleVoirCRComplet(from, session); return; }

  if (buttonId === 'nouvelle_visite_dossier') {
    const ctx = session.lastQueryAdresse ? ` au ${session.lastQueryAdresse}` : '';
    await sendTextMessage(from, `Je t'écoute${ctx}, raconte.`).catch(() => {});
    return;
  }

  // Boutons scoring pré-CR (prescore_9 / prescore_6 / prescore_3)
  if (buttonId.startsWith('prescore_')) {
    const { continueCrGeneration } = require('./flows');
    const score = parseInt(buttonId.replace('prescore_', ''), 10);
    if (isNaN(score)) { await sendTextMessage(from, 'Bouton scoring invalide.').catch(() => {}); return; }
    if (session.state !== 'attente_score_pre_cr') {
      await sendTextMessage(from, "Je n'attends pas de scoring là.").catch(() => {});
      return;
    }
    await continueCrGeneration(from, session, score);
    return;
  }

  if (buttonId.startsWith('score_')) {
    try { await handleScoreButton(from, buttonId, session); }
    catch (err) { console.error('[WhatsApp] ✗ Score button:', err.message); await sendTextMessage(from, "Erreur lors de l'enregistrement du score.").catch(() => {}); }
    return;
  }

  const prefixes = [
    { p: 'tunnel_', fn: () => { const { handleTunnelButton } = require('../snapss/tunnel'); return handleTunnelButton(from, buttonId); } },
    { p: 'agdis_', fn: () => { const { handleDisambiguationButton } = require('../snapss/disambiguation'); return handleDisambiguationButton(from, buttonId); } },
    { p: 'suivi_', fn: async () => { const { handleSuiviButton } = require('../cron/suivi-proactif'); await handleSuiviButton(from, buttonId); } },
    { p: 'crvendeur_', fn: () => handleCrVendeurButton(from, buttonId, session) },
    { p: 'notif_', fn: () => handleNotifButton(from, buttonId) },
    { p: 'rl_', fn: () => handleRelanceButton(from, buttonId) },
  ];
  for (const { p, fn } of prefixes) {
    if (buttonId.startsWith(p)) {
      try { await fn(); } catch (err) {
        console.error(`[WhatsApp] ✗ Bouton ${p}:`, err.message);
        if (p !== 'rl_') await sendTextMessage(from, 'Erreur lors du traitement.').catch(() => {});
      }
      return;
    }
  }

  if (buttonId.startsWith('query_acq_')) {
    const acqFullId = buttonId.replace('query_acq_', '');
    try {
      const { supabase } = require('../../shared/supabase');
      const { data: acq } = await supabase.from('acquereurs').select('id').eq('id', acqFullId).maybeSingle();
      if (acq) {
        const result = await sendDossierSummary(from, acq.id);
        if (result) {
          session.lastQueryAcquereurId = result.acquereurId;
          session.lastQueryBienId = result.bienId || null;
          session.lastQueryDernierJobId = result.dernierJobId || null;
          session.lastQueryAdresse = result.adresse || null;
        }
      } else {
        await sendTextMessage(from, 'Acquéreur introuvable.').catch(() => {});
      }
    } catch (err) { console.error('[WhatsApp] ✗ Bouton query_acq:', err.message); }
    return;
  }

  console.log(`[WhatsApp] Bouton inconnu: ${buttonId}`);
}

module.exports = { handleButtonReply };
