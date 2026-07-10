/**
 * dialer/twilio.js — Client Twilio Voice : appels sortants, présence locale FR/UK, AMD
 *
 * Env requises (validées au boot dans server.js — partiel = fail fast) :
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER_FR, TWILIO_NUMBER_UK
 * Env optionnelles :
 *   TWILIO_CLOSER_NUMBER     — numéro du closer à bridger (sinon passé dans le body de /api/calls/initiate)
 *   TWILIO_WEBHOOK_BASE_URL  — base publique des webhooks (défaut APP_URL ; ngrok en local)
 */

'use strict';

const TWILIO_KEYS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_NUMBER_FR', 'TWILIO_NUMBER_UK'];

let _client = null;
function getClient() {
  if (!_client) {
    const twilio = require('twilio');
    _client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  }
  return _client;
}

function isConfigured() {
  return TWILIO_KEYS.every((k) => process.env[k]);
}

function missingVars() {
  return TWILIO_KEYS.filter((k) => !process.env[k]);
}

function webhookBaseUrl() {
  const base = process.env.TWILIO_WEBHOOK_BASE_URL || process.env.APP_URL;
  return base ? base.replace(/\/+$/, '') : null;
}

/**
 * Normalise un numéro vers E.164. Un numéro en 0X XX… sans indicatif est
 * supposé français (la base prospects mélange "0787126760" et "+33602072334").
 */
function normalizePhoneNumber(raw) {
  if (!raw) return null;
  let s = String(raw).replace(/[\s.\-()]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^0[1-9]\d{8}$/.test(s)) s = '+33' + s.slice(1); // national FR → E.164
  if (!/^\+\d{8,15}$/.test(s)) return null;
  return s;
}

/**
 * Présence locale : numéro FR pour appeler la France, UK pour le Royaume-Uni.
 * Autre indicatif → null (on refuse l'appel plutôt que d'afficher un numéro
 * étranger : le taux de connexion s'effondre et le numéro finit flagué spam).
 */
function pickCallerId(e164) {
  if (!e164) return null;
  if (e164.startsWith('+33')) return process.env.TWILIO_NUMBER_FR || null;
  if (e164.startsWith('+44')) return process.env.TWILIO_NUMBER_UK || null;
  return null;
}

/**
 * Lance un appel sortant vers le lead, bridgé sur le closer via TwiML <Dial>.
 * Enregistrement activé + AMD async (détection répondeur native Twilio,
 * résultat AnsweredBy livré sur le webhook call-status).
 *
 * @param {string} leadPhoneNumber - numéro du lead (formats FR nationaux acceptés)
 * @param {object} [opts]
 * @param {string} [opts.callerId]     - force le numéro sortant (sinon choisi par indicatif)
 * @param {string} [opts.closerNumber] - numéro du closer (défaut TWILIO_CLOSER_NUMBER)
 * @returns {Promise<{callSid: string, to: string, from: string}>}
 */
async function initiateCall(leadPhoneNumber, opts = {}) {
  if (!isConfigured()) throw new Error('Twilio non configuré (' + missingVars().join(', ') + ')');

  const base = webhookBaseUrl();
  if (!base) throw new Error('APP_URL (ou TWILIO_WEBHOOK_BASE_URL) manquant — Twilio doit pouvoir joindre les webhooks. En local : ngrok + TWILIO_WEBHOOK_BASE_URL.');

  const to = normalizePhoneNumber(leadPhoneNumber);
  if (!to) throw new Error(`Numéro invalide : "${leadPhoneNumber}"`);

  const from = opts.callerId || pickCallerId(to);
  if (!from) throw new Error(`Pas de présence locale pour ${to} — seuls FR (+33) et UK (+44) sont couverts.`);

  const closer = normalizePhoneNumber(opts.closerNumber || process.env.TWILIO_CLOSER_NUMBER);
  if (!closer) throw new Error('Numéro closer manquant — TWILIO_CLOSER_NUMBER dans .env ou closerNumber dans le body.');

  const statusUrl = base + '/webhooks/twilio/call-status';
  const call = await getClient().calls.create({
    to,
    from,
    url: base + '/webhooks/twilio/voice?closer=' + encodeURIComponent(closer),
    method: 'POST',
    statusCallback: statusUrl,
    statusCallbackMethod: 'POST',
    statusCallbackEvent: ['completed'],
    record: true,
    recordingStatusCallback: statusUrl,
    recordingStatusCallbackMethod: 'POST',
    recordingStatusCallbackEvent: ['completed'],
    machineDetection: 'Enable',
    asyncAmd: true,
    asyncAmdStatusCallback: statusUrl,
    asyncAmdStatusCallbackMethod: 'POST',
  });

  try { require('../../shared/api-tracker').track('twilio', {}); } catch (_) {}
  console.log(`[DIALER] 📞 Appel lancé ${call.sid} — ${from} → ${to} (closer ${closer})`);
  return { callSid: call.sid, to, from };
}

/**
 * Détection répondeur : lit le résultat AMD natif Twilio sur la ressource Call.
 * Valeurs : human | machine_start | machine_end_beep | machine_end_silence |
 * machine_end_other | fax | unknown | null (AMD pas terminé).
 */
async function detectVoicemail(callSid) {
  const call = await getClient().calls(callSid).fetch();
  return call.answeredBy || null;
}

/** Header Basic Auth pour télécharger les enregistrements Twilio. */
function recordingAuthHeader() {
  const raw = process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN;
  return 'Basic ' + Buffer.from(raw).toString('base64');
}

/**
 * Vérifie la signature X-Twilio-Signature (pattern webhook WhatsApp : requis
 * en production, skip en dev pour les tests locaux).
 */
function verifyWebhookSignature(req) {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isConfigured()) return !isProd;

  const signature = req.headers['x-twilio-signature'];
  if (!signature) return !isProd;

  const base = webhookBaseUrl();
  if (!base) return !isProd;

  const { validateRequest } = require('twilio');
  return validateRequest(process.env.TWILIO_AUTH_TOKEN, signature, base + req.originalUrl, req.body || {});
}

module.exports = {
  TWILIO_KEYS,
  isConfigured,
  missingVars,
  normalizePhoneNumber,
  pickCallerId,
  initiateCall,
  detectVoicemail,
  recordingAuthHeader,
  verifyWebhookSignature,
  webhookBaseUrl,
};
