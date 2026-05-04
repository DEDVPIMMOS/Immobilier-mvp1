/** State Handler — handleTextMessage et gestion des états session */

const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { handleEditCrVendeur } = require('./cr-vendeur-handlers');
const { detectAndHandleCommand } = require('./commands');
const { classifyIntent } = require('./intent-classifier');
const { handleSelectionBien, handleCorrectionScore } = require('./correction-handlers');
const { handleCRModification, isPostCrExpired, isExitOk, isExitCancel, isAccidentalClick } = require('./cr-modification');
const { saveSession } = require('./session-store');

async function handleTextMessage(from, text) {
  const { getSession } = require('./flows');
  const { routeByIntent } = require('./intent-router');
  const { finalizeCrAfterPersist, PRESCORE_BUTTONS } = require('./cr-flow');

  console.log('[ROUTE] message reçu:', text);
  const session = await getSession(from);
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();

  // CR génération en cours
  if (session.state === 'generation_cr') {
    await sendTextMessage(from, 'Je rédige.').catch(() => {});
    return;
  }

  // Édition CR vendeur hebdo
  if (session.state === 'attente_edit_cr_vendeur') {
    await handleEditCrVendeur(from, trimmed, session);
    return;
  }

  // Confirmation d'une commande destructive en attente
  if (session.state === 'attente_confirmation_commande') {
    const pending = session.pendingCommand;
    const yes = /^(oui|ouais|ouai|ok|yep|yes|confirme|vas.?y|go|d'accord|yeah|carr[ée]ment|fais.le|absolument)\b/i.test(lower);
    const no = /^(non|nan|annule|oublie|laisse|stop|pas|surtout\s*pas)\b/i.test(lower);
    if (yes && pending) {
      session.state = 'idle'; session.pendingCommand = null;
      await saveSession(from, session);
      await detectAndHandleCommand(from, pending);
    } else if (no) {
      session.state = 'idle'; session.pendingCommand = null;
      await saveSession(from, session);
      await sendTextMessage(from, "C'est annulé.").catch(() => {});
    } else {
      await sendTextMessage(from, "J'ai pas capté. Tu confirmes ou pas ?").catch(() => {});
    }
    return;
  }

  // Attente du ressenti pré-CR
  if (session.state === 'attente_score_pre_cr') {
    if (isExitCancel(trimmed)) {
      session.state = 'idle'; session.pendingCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "Oublié.").catch(() => {});
      return;
    }
    await sendTextMessage(from, "Il me faut ton ressenti avant de rédiger. Coup de cœur, intéressé ou pas convaincu ?").catch(() => {});
    await sendQuickReplyButtons(from, 'Quel est ton ressenti sur cet acquéreur ?', PRESCORE_BUTTONS).catch(() => {});
    return;
  }

  // Sélection d'un bien parmi candidats (fuzzy match)
  if (session.state === 'attente_selection_bien') {
    const { persistVisitData } = require('./persist');
    await handleSelectionBien(from, trimmed, session, persistVisitData, async (ids) => {
      await finalizeCrAfterPersist(from, session, ids);
    });
    return;
  }

  // Correction d'un score après clic accidentel
  if (session.state === 'attente_correction_score') {
    await handleCorrectionScore(from, trimmed, session);
    return;
  }

  // État post_cr : classifier avant d'envoyer en modification
  if (session.state === 'post_cr') {
    if (isPostCrExpired(session)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
    } else if (isAccidentalClick(trimmed)) {
      session.lastCR = { ...session.lastCR, timestamp: Date.now() };
      await saveSession(from, session);
      await sendTextMessage(from, "Pas de souci, on garde le CR tel quel.").catch(() => {}); return;
    } else if (isExitOk(trimmed)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "C'est noté.").catch(() => {}); return;
    } else if (isExitCancel(trimmed)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "Oublié.").catch(() => {}); return;
    } else if (session.modificationExplicite) {
      session.modificationExplicite = false;
      await saveSession(from, session);
      await handleCRModification(from, trimmed, session); return;
    } else {
      const { intent } = await classifyIntent(trimmed, from);
      console.log(`[ROUTE] post_cr classifier: ${intent}`);
      if (intent === 'modification_cr' || intent === 'correction_cr') { await handleCRModification(from, trimmed, session); return; }
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
    }
  }

  // Tout le reste → classification par intent
  await routeByIntent(from, trimmed);
}

module.exports = { handleTextMessage };
