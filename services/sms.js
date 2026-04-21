/**
 * Service SMS — Twilio
 * Envoi de relances SMS aux acquéreurs
 */
const twilio = require('twilio');

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const fromNumber = process.env.TWILIO_PHONE_NUMBER;

const client = accountSid && authToken ? twilio(accountSid, authToken) : null;

/**
 * Envoie un SMS de relance à l'acquéreur
 * @param {string} phone - Téléphone (format E.164, ex: +33612345678)
 * @param {string} acquereurNom - Nom de l'acquéreur
 * @param {string} bienAdresse - Adresse du bien visité
 * @returns {Promise<boolean>} true si envoyé
 */
async function sendRelanceSMS(phone, acquereurNom, bienAdresse) {
  if (!client || !fromNumber || !phone) {
    return false;
  }
  const phoneNorm = phone.replace(/\s/g, '').startsWith('+') ? phone : `+33${phone.replace(/^0/, '')}`;
  const message = `Bonjour ${acquereurNom || 'Monsieur/Madame'}, avez-vous des questions suite à votre visite ${bienAdresse ? `du ${bienAdresse}` : ''} ? Je reste à votre disposition.`;
  try {
    await client.messages.create({
      body: message,
      from: fromNumber,
      to: phoneNorm,
    });
    console.log('[SMS] Relance envoyée:', phoneNorm);
    return true;
  } catch (err) {
    console.error('[SMS] Erreur:', err.message);
    return false;
  }
}

module.exports = { sendRelanceSMS };
