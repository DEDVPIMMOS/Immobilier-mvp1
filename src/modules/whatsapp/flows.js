/** Flows WhatsApp — orchestrateur (importe et réexporte les sous-modules) */

// Session persistée Supabase + cache mémoire Proxy
const { getSession: _loadSession, saveSession } = require('./session-store');
const sessionCache = {};

async function getSession(from) {
  if (!sessionCache[from]) {
    const loaded = await _loadSession(from);
    sessionCache[from] = new Proxy(loaded, {
      set(obj, prop, value) {
        obj[prop] = value;
        saveSession(from, obj).catch(() => {});
        return true;
      },
    });
  }
  return sessionCache[from];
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
