/** Modification post-CR : régénère le CR vendeur selon instruction de l'agent */

const { sendTextMessage, sendQuickReplyButtons } = require('./client');
const { callGroq, extractContent } = require('../../shared/groq-client');
const errorLogger = require('../../shared/error-logger');

const POST_CR_TTL_MS = 10 * 60 * 1000;
const EXIT_OK_RE = /^(ok|c'est bon|parfait|envoie|envoie.?le|nickel|super|merci|tr[èe]s bien|impeccable|top)\b/i;
const EXIT_CANCEL_RE = /^(oublie|annule|laisse\s*tomber|tant\s*pis|non|stop)\b/i;
const ACCIDENTAL_CLICK_RE = /(pas\s*fait\s*expr[èe]s|mauvais\s*clic|faux\s*clic|pas\s*voulu|cliqu[eé]\s*par\s*erreur)/i;
const EXIT_OTHER_RE = /^(bonjour|salut|hello|hey|coucou|c'est quoi|quelle est|quels? sont|comment|pourquoi|qu'est.?ce|dis.moi c'est|explique)/i;

function isPostCrExpired(session) {
  return !session.lastCR || (Date.now() - (session.lastCR.timestamp || 0)) > POST_CR_TTL_MS;
}

function isExitOk(text) { return EXIT_OK_RE.test(text.trim()); }
function isExitCancel(text) { return EXIT_CANCEL_RE.test(text.trim()); }
function isAccidentalClick(text) { return ACCIDENTAL_CLICK_RE.test(text.trim()); }
function isClearlyNotCR(text) { return EXIT_OTHER_RE.test(text.trim()); }

async function regenerateCr(crVendeur, instruction) {
  const systemPrompt = `Tu as rédigé ce CR propriétaire pour un agent immobilier. L'agent te demande une modification. Applique UNIQUEMENT ce qu'il demande — ne change rien d'autre. Même longueur, même style, même ton. Renvoie UNIQUEMENT le nouveau texte du CR, sans commentaire.`;

  const userPrompt = `CR propriétaire actuel :
"""
${crVendeur}
"""

Instruction de l'agent : "${instruction}"`;

  const data = await callGroq(
    [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
    { temperature: 0.3, max_tokens: 800, module: 'cr-modification' },
  );
  return extractContent(data);
}

async function handleCRModification(from, instruction, session) {
  if (!session.lastCR?.crVendeur) {
    await sendTextMessage(from, "Pas de CR en mémoire à modifier.").catch(() => {});
    return;
  }

  await sendTextMessage(from, 'Je corrige.').catch(() => {});

  let newCr;
  try {
    newCr = await regenerateCr(session.lastCR.crVendeur, instruction);
  } catch (err) {
    errorLogger.log('[CR-MOD]', err instanceof Error ? err : new Error(String(err)));
    console.error('[CR-MOD] ✗ Groq échoué:', err.message);
    await sendTextMessage(from, 'Erreur à la correction. Réessaie.').catch(() => {});
    return;
  }

  if (!newCr) {
    await sendTextMessage(from, "Pas réussi. Reformule ?").catch(() => {});
    return;
  }

  // Mettre à jour la session (l'état post_cr reste actif pour permettre d'autres modifs)
  session.lastCR = { ...session.lastCR, crVendeur: newCr, timestamp: Date.now() };
  session.lastCrVendeur = newCr;

  await sendTextMessage(from, '📋 *CR Propriétaire :*\n\n' + newCr).catch(() => {});
  await sendQuickReplyButtons(from, '—', [
    { id: 'send_to_owner', title: 'Envoyer au proprio' },
    { id: 'regenerate_cr', title: 'Modifier' },
    { id: 'see_internal', title: 'Notes internes' },
  ]).catch(() => {});

  console.log(`[CR-MOD] ✓ CR modifié (${newCr.length} chars) avec instruction: "${instruction.slice(0, 60)}"`);

  // Correction DB best-effort si pattern "X pas Y" détecté
  if (/\bpas\b/i.test(instruction) && session.lastBienId) {
    try {
      const { handleCorrectionCR } = require('./correction-handlers');
      await handleCorrectionCR(from, instruction, session, async () => {});
    } catch (_) {}
  }
}

module.exports = { handleCRModification, isPostCrExpired, isExitOk, isExitCancel, isAccidentalClick, isClearlyNotCR, POST_CR_TTL_MS };
