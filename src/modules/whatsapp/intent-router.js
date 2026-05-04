/** Intent Router — routeByIntent dispatches par intent classifié */

const { sendTextMessage } = require('./client');
const { handleDossierQuery } = require('./query');
const { handleFreeMessage } = require('./agent');
const { detectAndHandleCommand, detectCommand } = require('./commands');
const { classifyIntent } = require('./intent-classifier');
const { handleGeneralQuestion } = require('./assistant');
const { handleCorrectionCR } = require('./correction-handlers');
const { handleCRModification } = require('./cr-modification');
const { saveSession } = require('./session-store');

const DESTRUCTIVE_COMMANDS = ['mark_lost'];
function actionLabel(type, nom) {
  if (type === 'mark_lost') return `marquer ${nom || 'ce contact'} comme perdu`;
  return 'cette action';
}

async function routeByIntent(from, content) {
  const { getSession } = require('./flows');
  const { handlePostVisitCR } = require('./cr-flow');

  console.log('[ROUTE] routeByIntent atteint');
  const clean = String(content || '').trim();
  if (!clean) return;

  const { intent, confidence, extracted } = await classifyIntent(clean, from);
  console.log(`[INTENT] from:${from} intent:${intent} confidence:${confidence}`);

  switch (intent) {
    case 'cr_visite':
      await handlePostVisitCR(from, clean);
      return;

    case 'correction': {
      const session = await getSession(from);
      const recent = session.lastScoreAt && (Date.now() - session.lastScoreAt) < 5 * 60 * 1000;
      if (recent && session.lastScoreDossierId) {
        session.state = 'attente_correction_score';
        await saveSession(from, session);
        await sendTextMessage(from, 'Quel est le bon score ?').catch(() => {});
      } else {
        await sendTextMessage(from, "C'est oublié.").catch(() => {});
      }
      return;
    }

    case 'correction_cr': {
      const session = await getSession(from);
      await handleCorrectionCR(from, clean, session, handleFreeMessage);
      return;
    }

    case 'modification_cr': {
      const session = await getSession(from);
      if (session.lastCR?.crVendeur) {
        await handleCRModification(from, clean, session);
      } else {
        await handleFreeMessage(from, clean, session);
      }
      return;
    }

    case 'question_dossier': {
      const result = await handleDossierQuery(from, clean);
      if (result) {
        const session = await getSession(from);
        session.lastQueryAcquereurId = result.acquereurId;
        session.lastQueryBienId = result.bienId || null;
        session.lastQueryDernierJobId = result.dernierJobId || null;
        session.lastQueryAdresse = result.adresse || null;
        await saveSession(from, session);
      }
      return;
    }

    case 'commande': {
      const type = detectCommand(clean);
      if (type && DESTRUCTIVE_COMMANDS.includes(type)) {
        const session = await getSession(from);
        session.pendingCommand = clean;
        session.state = 'attente_confirmation_commande';
        await saveSession(from, session);
        const nom = extracted?.nom_personne || null;
        await sendTextMessage(from, `Confirme : tu veux ${actionLabel(type, nom)} ?`).catch(() => {});
        return;
      }
      const done = await detectAndHandleCommand(from, clean);
      if (!done) {
        await handleFreeMessage(from, clean, await getSession(from));
      }
      return;
    }

    case 'question_generale': {
      const session = await getSession(from);
      await handleGeneralQuestion(from, clean, session);
      return;
    }

    case 'conversation':
    default: {
      const session = await getSession(from);
      await handleFreeMessage(from, clean, session);
      return;
    }
  }
}

module.exports = { routeByIntent };
