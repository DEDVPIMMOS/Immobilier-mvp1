/**
 * services/calendar-trigger.js
 * Détecte les visites terminées dans Google Calendar et envoie un WhatsApp à l'agent
 * CRON : GET /api/cron/calendar-check (toutes les 15 min)
 */

const { sendTextMessage } = require('../whatsapp/client');

// Anti-doublon : Map event ID → timestamp, TTL 24h
const _sentEvents = new Map();
const EVENT_TTL_MS = 24 * 60 * 60 * 1000;

function cleanExpired() {
  const now = Date.now();
  for (const [id, ts] of _sentEvents) {
    if (now - ts > EVENT_TTL_MS) _sentEvents.delete(id);
  }
}

/**
 * Initialise le client Google Calendar avec Service Account (GoogleAuth)
 */
async function getCalendarClient() {
  const { google } = require('googleapis');
  const clientEmail = process.env.GOOGLE_CLIENT_EMAIL;
  const privateKey = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!clientEmail || !privateKey) return null;

  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: clientEmail,
      private_key: privateKey,
    },
    scopes: ['https://www.googleapis.com/auth/calendar'],
  });

  const authClient = await auth.getClient();
  console.log('[Calendar] GoogleAuth getClient SUCCESS');

  return google.calendar({ version: 'v3', auth: authClient });
}

/**
 * Extrait une adresse d'un titre de calendrier
 * "Visite 45 rue de Rivoli" → "45 rue de Rivoli"
 * "RDV Mme Martin - 12 rue de Passy" → "12 rue de Passy"
 */
function extractAdresse(title) {
  if (!title) return null;
  // Pattern : numéro + rue/avenue/boulevard/place/allée/impasse/passage
  const match = title.match(/(\d+[\s,]*(?:bis|ter)?\s*(?:rue|avenue|av\.|boulevard|bd\.|place|allée|impasse|passage|chemin|route|quai)\s+[^,\-–]+)/i);
  if (match) return match[1].trim();
  // Fallback : tout après "visite" ou après un tiret
  const afterVisite = title.match(/visite\s+(?:à\s+|au\s+|chez\s+)?(.+)/i);
  if (afterVisite) return afterVisite[1].replace(/^[-–—]\s*/, '').trim();
  const afterDash = title.match(/[-–—]\s*(.+)/);
  if (afterDash) return afterDash[1].trim();
  return null;
}

/**
 * Vérifie si un titre/description ressemble à une visite
 */
function isVisiteEvent(event) {
  const title = (event.summary || '').toLowerCase();
  const desc = (event.description || '').toLowerCase();
  const location = (event.location || '').toLowerCase();
  if (title.includes('visite') || desc.includes('visite')) return true;
  // Adresse dans le titre (numéro + rue)
  if (/\d+\s*(rue|avenue|boulevard|place|allée)/i.test(event.summary || '')) return true;
  // Location remplie (souvent = adresse)
  if (location && /\d/.test(location)) return true;
  return false;
}

/**
 * Récupère les événements terminés des 2 dernières heures et envoie des WhatsApp
 */
async function runCalendarCheck() {
  const agentPhone = (process.env.WHATSAPP_AGENT_PHONE || '').trim();
  if (!agentPhone) { console.warn('[Calendar] WHATSAPP_AGENT_PHONE non configuré'); return { success: false, sent: 0 }; }

  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) { console.warn('[Calendar] GOOGLE_CALENDAR_ID non configuré'); return { success: false, sent: 0 }; }

  let calendar;
  try {
    calendar = await getCalendarClient();
    if (!calendar) { console.warn('[Calendar] Google Calendar non configuré (clés manquantes)'); return { success: false, sent: 0 }; }
  } catch (err) {
    console.error('[Calendar] Error:', err.message);
    return { success: false, sent: 0, error: err.message };
  }

  cleanExpired();

  const now = new Date();
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);

  console.log('[Calendar] Checking events...');

  let events = [];
  try {
    const res = await calendar.events.list({
      calendarId,
      timeMin: twoHoursAgo.toISOString(),
      timeMax: now.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 20,
    });
    events = res.data.items || [];
  } catch (err) {
    console.error('[Calendar] Error:', err.message);
    return { success: false, sent: 0, error: err.message };
  }

  console.log(`[Calendar] Found ${events.length} events`);

  // Filtrer : terminés + type visite + pas déjà envoyé
  const visites = events.filter(e => {
    const endTime = new Date(e.end?.dateTime || e.end?.date || 0);
    if (endTime > now) return false; // pas encore terminé
    if (!isVisiteEvent(e)) return false;
    if (_sentEvents.has(e.id)) return false;
    return true;
  });

  let sent = 0;
  const agentPrenom = process.env.WHATSAPP_AGENT_PRENOM || '';

  for (const event of visites) {
    console.log(`[Calendar] Visit detected: ${event.summary}`);
    const adresse = extractAdresse(event.summary) || event.location || null;
    const prenomPart = agentPrenom ? `${agentPrenom}, ` : '';
    const adressePart = adresse ? `à ${adresse} ` : '';

    const msg = `${prenomPart}tu sors de visite ${adressePart}? Envoie-moi un vocal, je m'occupe du CR ! 🎙`;

    try {
      console.log('[Calendar] Sending WhatsApp...');
      await sendTextMessage(agentPhone, msg);
      _sentEvents.set(event.id, Date.now());
      sent++;
      console.log(`[Calendar] ✓ WhatsApp envoyé pour "${event.summary}"`);
    } catch (err) {
      console.error(`[Calendar] Error: ${err.message}`);
    }
  }

  console.log(`[Calendar] Check terminé — ${events.length} événements, ${visites.length} visites, ${sent} envoyé(s)`);
  return { success: true, sent, eventsChecked: events.length, visitesDetectees: visites.length };
}

module.exports = { runCalendarCheck, extractAdresse, isVisiteEvent };
