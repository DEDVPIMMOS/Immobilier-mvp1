/** Flows WhatsApp — orchestrateur (importe et réexporte les sous-modules) */

const { getSession: _loadSession } = require('./session-store');

async function getSession(from) {
  return _loadSession(from);
}

// Importer les sous-modules
const { handleTextMessage } = require('./state-handler');
const { routeByIntent } = require('./intent-router');
const { handlePostVisitCR, continueCrGeneration } = require('./cr-flow');
const { handleButtonReply } = require('./button-handlers');

module.exports = {
  getSession,
  handleTextMessage,
  routeByIntent,
  handlePostVisitCR,
  continueCrGeneration,
  handleButtonReply,
};
