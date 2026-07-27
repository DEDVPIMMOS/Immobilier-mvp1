/**
 * services/whatsapp.js
 * Envoi de messages via WhatsApp Business Cloud API (Meta)
 */

const errorLogger = require('../../shared/error-logger');
const apiTracker = require('../../shared/api-tracker');

const GRAPH_BASE = 'https://graph.facebook.com/v21.0';
const TOKEN = () => process.env.WHATSAPP_ACCESS_TOKEN;
const PHONE_ID = () => process.env.WHATSAPP_PHONE_NUMBER_ID;

function headers() {
  return { Authorization: `Bearer ${TOKEN()}`, 'Content-Type': 'application/json' };
}

async function callMeta(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = JSON.stringify(body.error || body);
    const apiErr = new Error(`WhatsApp API ${res.status}: ${detail}`);
    errorLogger.log('[WhatsApp]', apiErr);
    console.error(`[WhatsApp] ✗ ${res.status} — ${detail}`);
    throw apiErr;
  }
  return body;
}

function messagesUrl() {
  return `${GRAPH_BASE}/${PHONE_ID()}/messages`;
}

/**
 * Envoie un message texte simple
 * @param {string} to - Numéro au format international sans + (ex: 33612345678)
 * @param {string} text - Contenu du message
 */
async function sendTextMessage(to, text) {
  console.log(`[WhatsApp] → Envoi texte à ${to} (${text.length} chars)`);
  const data = await callMeta(messagesUrl(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
  });
  apiTracker.track('whatsapp', { sent: true });
  console.log(`[WhatsApp] ✓ Texte envoyé à ${to} — wamid: ${data.messages?.[0]?.id || '?'}`);
  return data;
}

/**
 * Marque le message lu + affiche "en train d'écrire…" (max ~25s ou jusqu'à
 * l'envoi de la réponse). Best-effort : l'appelant catch, jamais bloquant.
 * @param {string} messageId - wamid du message entrant
 */
async function sendTypingIndicator(messageId) {
  if (!messageId) return;
  await callMeta(messagesUrl(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
      typing_indicator: { type: 'text' },
    }),
  });
}

/**
 * Envoie des boutons Quick Reply (max 3, titre max 20 chars)
 * @param {string} to
 * @param {string} bodyText - Texte du message
 * @param {Array<{id: string, title: string}>} buttons
 */
async function sendQuickReplyButtons(to, bodyText, buttons) {
  console.log(`[WhatsApp] → Envoi boutons à ${to} (${buttons.length})`);
  const data = await callMeta(messagesUrl(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: bodyText },
        action: {
          buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })),
        },
      },
    }),
  });
  apiTracker.track('whatsapp', { sent: true });
  console.log(`[WhatsApp] ✓ Boutons envoyés à ${to} — wamid: ${data.messages?.[0]?.id || '?'}`);
  return data;
}

/**
 * Envoie un message LISTE interactive (interactive type "list") : un bouton qui ouvre un menu
 * de lignes groupées par section. Contraintes Meta : ≤ 10 lignes AU TOTAL, titre de bouton
 * ≤ 20 car, titres de section/ligne ≤ 24 car, description ≤ 72 car — à respecter côté appelant.
 * @param {string} to
 * @param {string} bodyText - texte du message
 * @param {string} buttonText - libellé du bouton qui ouvre la liste (ex. "Choisir un lien")
 * @param {Array<{title: string, rows: Array<{id: string, title: string, description?: string}>}>} sections
 */
async function sendListMessage(to, bodyText, buttonText, sections) {
  const nRows = (sections || []).reduce((n, s) => n + ((s.rows && s.rows.length) || 0), 0);
  console.log(`[WhatsApp] → Envoi liste à ${to} (${(sections || []).length} sections, ${nRows} lignes)`);
  const data = await callMeta(messagesUrl(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: bodyText },
        action: {
          button: buttonText,
          sections: (sections || []).map((s) => ({
            title: s.title,
            rows: (s.rows || []).map((r) => ({ id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) })),
          })),
        },
      },
    }),
  });
  apiTracker.track('whatsapp', { sent: true });
  console.log(`[WhatsApp] ✓ Liste envoyée à ${to} — wamid: ${data.messages?.[0]?.id || '?'}`);
  return data;
}

/**
 * Envoie un template pré-approuvé
 * @param {string} to
 * @param {string} templateName - Nom du template (ex: hello_world)
 * @param {string} languageCode - Code langue (défaut: fr)
 */
async function sendTemplate(to, templateName, languageCode = 'fr') {
  console.log(`[WhatsApp] → Envoi template "${templateName}" à ${to}`);
  const data = await callMeta(messagesUrl(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: { name: templateName, language: { code: languageCode } },
    }),
  });
  apiTracker.track('whatsapp', { sent: true });
  console.log(`[WhatsApp] ✓ Template "${templateName}" envoyé à ${to} — wamid: ${data.messages?.[0]?.id || '?'}`);
  return data;
}

/**
 * Télécharge un média WhatsApp (audio, image, etc.)
 * @param {string} mediaId - ID du média reçu dans le webhook
 * @returns {Promise<Buffer>} - Buffer du fichier
 */
async function downloadMedia(mediaId) {
  console.log(`[WhatsApp] → Téléchargement média ${mediaId}`);

  // Étape 1 : récupérer l'URL du fichier
  const meta = await callMeta(`${GRAPH_BASE}/${mediaId}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${TOKEN()}` },
  });
  const mediaUrl = meta.url;
  if (!mediaUrl) throw new Error(`WhatsApp: pas d'URL pour le média ${mediaId}`);

  // Étape 2 : télécharger le fichier
  const res = await fetch(mediaUrl, { headers: { Authorization: `Bearer ${TOKEN()}` } });
  if (!res.ok) throw new Error(`WhatsApp: téléchargement média échoué ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());

  console.log(`[WhatsApp] ✓ Média ${mediaId} téléchargé (${buffer.length} bytes, type: ${meta.mime_type || '?'})`);
  return buffer;
}

module.exports = { sendTextMessage, sendQuickReplyButtons, sendListMessage, sendTemplate, downloadMedia, sendTypingIndicator };
