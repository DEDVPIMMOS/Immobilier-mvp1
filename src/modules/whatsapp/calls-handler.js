/**
 * calls-handler.js — Detection audio appel commercial + commande /appel
 */

const { processCall } = require('../calls/pipeline');
const { downloadMedia, sendTextMessage } = require('./client');
const { getSession } = require('./flows');
const { saveSession } = require('./session-store');

/**
 * Gere la commande /appel : arme la session en attente d'un audio d'appel.
 * @param {string} from - Numero WhatsApp
 * @returns {Promise<void>}
 */
async function handleAppelCommand(from) {
  const session = await getSession(from);
  session.state = 'attente_appel_audio';
  await saveSession(from, session);
  await sendTextMessage(from, "OK, envoie l'audio de ton appel.").catch(() => {});
}

/**
 * Gere un message audio quand la session est en attente_appel_audio.
 * Download + pipeline calls + envoi feedback.
 * @param {Object} msg - Message WhatsApp brut
 * @returns {Promise<boolean>} true si gere, false si pas en attente appel
 */
async function handleCallAudio(msg) {
  const from = msg.from;
  const session = await getSession(from);

  if (session.state !== 'attente_appel_audio') return false;

  session.state = 'idle';
  const mediaId = msg.audio?.id;
  const mimeType = msg.audio?.mime_type || 'audio/ogg';

  if (!mediaId) {
    console.error('[calls-handler] Audio sans mediaId');
    return true;
  }

  console.log(`[calls-handler] Audio appel recu de ${from} — mediaId: ${mediaId}`);

  let buffer;
  try {
    buffer = await downloadMedia(mediaId);
    console.log(`[calls-handler] Download OK (${(buffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error('[calls-handler] Download failed:', err.message);
    await sendTextMessage(from, "Echec du telechargement. Reenvoie l'audio.").catch(() => {});
    return true;
  }

  try {
    const feedback = await processCall(buffer, msg.id, mimeType);
    await sendTextMessage(from, feedback).catch(() => {});
  } catch (err) {
    console.error('[calls-handler] Pipeline failed:', err.message);
    if (err.error_step === 'transcription') {
      await sendTextMessage(from, "Transcription impossible, reenvoie l'audio.").catch(() => {});
    } else {
      await sendTextMessage(from, "Erreur pendant l'analyse. Reessaie.").catch(() => {});
    }
  }

  return true;
}

module.exports = { handleAppelCommand, handleCallAudio };
