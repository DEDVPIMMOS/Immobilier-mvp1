/**
 * routes/whatsapp.js
 * Webhooks WhatsApp Business API (Meta)
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { downloadMedia, sendTextMessage } = require('./client');
const { handlePostVisitCR, handleButtonReply, handleTextMessage, getSession, routeByIntent } = require('./flows');
const { supabase } = require('../../shared/supabase');

// Keywords Deepgram — cache 1h, chargés depuis Supabase (noms propres + rues)
let _kwCache = { data: null, expiry: 0 };
const STATIC_KW = ['Exelmans:2', 'Faisanderie:2', 'Tocqueville:2', 'Spontini:2', 'Courcelles:2', 'Boissière:2', 'Guynemer:2', 'Marbeau:2', 'Ranelagh:2', 'Presbourg:2', 'Bourdonnais:2', 'Suffren:2'];
async function getKeywords() {
  if (Date.now() < _kwCache.expiry && _kwCache.data) return _kwCache.data;
  const kw = [...STATIC_KW];
  try {
    if (supabase) {
      const [acqRes, bienRes] = await Promise.all([
        supabase.from('acquereurs').select('nom').limit(100),
        supabase.from('biens').select('adresse').limit(100),
      ]);
      (acqRes.data || []).forEach(a => { if (a.nom) kw.push(`${a.nom}:2`); });
      (bienRes.data || []).forEach(b => {
        if (b.adresse) { const rue = b.adresse.replace(/^\d+\s*/, '').replace(/,.*$/, '').trim(); if (rue) kw.push(`${rue}:2`); }
      });
    }
  } catch (err) { console.warn('[Keywords] fetch fail:', err.message); }
  const result = [...new Set(kw)].slice(0, 100);
  _kwCache = { data: result, expiry: Date.now() + 3600000 };
  return result;
}

/**
 * Vérifie la signature X-Hub-Signature-256 de Meta.
 * Dev (pas de WHATSAPP_APP_SECRET) : skip pour faciliter les tests locaux.
 * Prod (NODE_ENV=production) : secret obligatoire ET signature valide, sinon rejet.
 */
function verifyWebhookSignature(req) {
  const signature = req.headers['x-hub-signature-256'];
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  const isProd = process.env.NODE_ENV === 'production';

  if (!appSecret) {
    if (isProd) {
      console.error('[WhatsApp] ✗ WHATSAPP_APP_SECRET absent en production — webhook rejeté');
      return false;
    }
    return true;
  }
  if (!signature || !req.rawBody) return false;

  const expected = 'sha256=' + crypto
    .createHmac('sha256', appSecret)
    .update(req.rawBody)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch { return false; }
}

const errorLog = require('../../shared/error-logger');
const apiTracker = require('../../shared/api-tracker');
const { saveSession } = require('./session-store');

// Promise.race contre une horloge — rejette avec Timeout si `promise` ne se résout pas à temps
function withTimeout(promise, ms, label) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(`Timeout ${label} après ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

// Anti-réentrance audio par numéro — un seul handleAudioMessage à la fois par `from`
const _audioInFlight = new Set();
const AUDIO_HANDLER_TIMEOUT_MS = 90_000;
const WHISPER_TIMEOUT_MS = 30_000;

// Anti-doublon message_id — empêche les doublons Meta webhook retry.
// Persistant via table whatsapp_messages_processed (survit au restart Railway
// et aux workers multiples). Fallback in-memory si Supabase est down.
const DEDUP_TTL_HOURS = 24;
const _dedupFallback = new Map();
const DEDUP_FALLBACK_TTL_MS = 3600000; // 1h

// Nettoyage DB : supprime toutes les 6h les rows > 24h
setInterval(async () => {
  if (!supabase) return;
  const cutoff = new Date(Date.now() - DEDUP_TTL_HOURS * 3600000).toISOString();
  const { error } = await supabase
    .from('whatsapp_messages_processed')
    .delete()
    .lt('created_at', cutoff);
  if (error) console.warn('[WhatsApp dedup] cleanup error:', error.message);
}, 6 * 3600000);

// Nettoyage fallback in-memory
setInterval(() => {
  const cutoff = Date.now() - DEDUP_FALLBACK_TTL_MS;
  for (const [id, ts] of _dedupFallback) if (ts < cutoff) _dedupFallback.delete(id);
}, 10 * 60 * 1000);

/**
 * Check + insert atomique d'un message_id.
 * Retourne true si déjà vu (doublon), false si nouveau.
 */
async function isMessageDuplicate(messageId) {
  if (!messageId) return false;
  if (!supabase) {
    if (_dedupFallback.has(messageId)) return true;
    _dedupFallback.set(messageId, Date.now());
    return false;
  }
  try {
    const { data, error } = await supabase
      .from('whatsapp_messages_processed')
      .upsert({ message_id: messageId }, { onConflict: 'message_id', ignoreDuplicates: true })
      .select('message_id');
    if (error) throw error;
    // data = [] → conflit ignoré → doublon
    return !data || data.length === 0;
  } catch (err) {
    console.warn('[WhatsApp dedup] Supabase indispo, fallback in-memory:', err.message);
    if (_dedupFallback.has(messageId)) return true;
    _dedupFallback.set(messageId, Date.now());
    return false;
  }
}

const fs = require('fs');
const Groq = require('groq-sdk');
const { handleAppelCommand, handleCallAudio, handleLeadConfirmation } = require('./calls-handler');
const { handleRedactionCommand, handleRedactionReply, handleRedactionRetouche } = require('../snapss/redaction-command');
const { handleTunnelText } = require('../snapss/tunnel');

/** Groq Whisper — transcription principale */
async function transcribeWithWhisper(buffer) {
  if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY manquant');
  const tmpPath = `/tmp/audio_${Date.now()}.ogg`;
  fs.writeFileSync(tmpPath, buffer);
  try {
    const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    const result = await withTimeout(
      groq.audio.transcriptions.create({
        file: fs.createReadStream(tmpPath),
        model: 'whisper-large-v3',
        language: 'fr',
        response_format: 'text',
      }),
      WHISPER_TIMEOUT_MS,
      'Whisper',
    );
    apiTracker.track('groq', {});
    return (typeof result === 'string' ? result : result.text || '').trim();
  } finally {
    try { fs.unlinkSync(tmpPath); } catch (_) {}
  }
}

/** Deepgram Nova-2 — fallback avec keywords */
async function transcribeWithDeepgram(buffer, mimeType) {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error('DEEPGRAM_API_KEY manquant');
  const url = new URL('https://api.deepgram.com/v1/listen');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('model', 'nova-2');
  const kw = await getKeywords();
  for (const k of kw) url.searchParams.append('keywords', k);
  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': mimeType || 'audio/ogg' },
    body: buffer, signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('Deepgram: ' + (await res.text()));
  apiTracker.track('deepgram', {});
  const data = await res.json();
  return (data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '').trim();
}

/** Transcription : Whisper d'abord, Deepgram en fallback */
async function transcribeBuffer(buffer, mimeType) {
  try {
    const transcript = await transcribeWithWhisper(buffer);
    if (transcript) { console.log('[TRANSCRIBE] Whisper OK'); return transcript; }
  } catch (err) {
    console.warn('[TRANSCRIBE] Whisper failed, fallback Deepgram:', err.message);
  }
  console.log('[TRANSCRIBE] Fallback Deepgram');
  return await transcribeWithDeepgram(buffer, mimeType);
}

/**
 * Gère un message audio WhatsApp : download → transcription → réponse
 * Vérifie l'état de la session pour savoir si le flow conversationnel est actif
 */
async function handleAudioMessage(msg) {
  const from = msg.from;
  const mediaId = msg.audio?.id;
  const mimeType = msg.audio?.mime_type || 'audio/ogg';

  if (!mediaId) {
    console.error('[WhatsApp] Audio sans mediaId');
    return;
  }

  // Calls pipeline — audio d'appel commercial B2B (gere son propre download)
  if (await handleCallAudio(msg)) return;

  const session = await getSession(from);
  console.log(`[WhatsApp] 🎙️ Audio reçu de ${from} — mediaId: ${mediaId}, mime: ${mimeType}, state: ${session.state}`);

  const t0 = Date.now();

  let buffer;
  try {
    buffer = await downloadMedia(mediaId);
    console.log(`[WhatsApp] ⏱️ Download audio: ${((Date.now() - t0) / 1000).toFixed(1)}s (${(buffer.length / 1024).toFixed(0)} KB)`);
  } catch (err) {
    console.error(`[WhatsApp] ✗ Téléchargement audio échoué après ${((Date.now() - t0) / 1000).toFixed(1)}s:`, err.message);
    await sendTextMessage(from, "Échec du téléchargement du vocal. Réessaie.").catch((e) =>
      console.error('[WhatsApp] ✗ Envoi message erreur échoué:', e.message),
    );
    return;
  }

  let transcript;
  const t1 = Date.now();
  try {
    transcript = await transcribeBuffer(buffer, mimeType);
    console.log(`[WhatsApp] ⏱️ Transcription Deepgram: ${((Date.now() - t1) / 1000).toFixed(1)}s — ${transcript.length} chars`);
  } catch (err) {
    console.error(`[WhatsApp] ✗ Transcription échouée après ${((Date.now() - t1) / 1000).toFixed(1)}s:`, err.message);
    await sendTextMessage(from, "La transcription a échoué. Réessaie.").catch((e) =>
      console.error('[WhatsApp] ✗ Envoi message erreur échoué:', e.message),
    );
    return;
  }

  // Si en attente de confirmation et transcript vide → redemander
  if (!transcript && session.state === 'attente_confirmation_commande') {
    await sendTextMessage(from, "J'ai pas capté. Tu confirmes ou pas ?").catch(() => {});
    return;
  }
  if (!transcript) {
    await sendTextMessage(from, "Je n'ai pas capté ton vocal. Recommence ?").catch(() => {});
    return;
  }

  // Qualification vocal — déclenchée par texte "/qualification" précédent
  if (session.state === 'attente_qualification_vocal') {
    session.state = 'idle';
    await saveSession(from, session);
    const { handleQualificationVocal } = require('./qualification');
    await handleQualificationVocal(from, transcript);
    return;
  }

  // Lead vocal — déclenché par texte "/lead" précédent
  if (session.state === 'attente_lead_vocal') {
    session.state = 'idle';
    await saveSession(from, session);
    const { handleLeadVocal } = require('../leads/vocal-flow');
    await handleLeadVocal(from, transcript);
    return;
  }

  // Confirmation commande destructive par vocal
  if (session.state === 'attente_confirmation_commande') {
    const lower = transcript.trim().toLowerCase();
    const yes = /^(oui|ouais|ouai|ok|yes|vas.?y|confirme|go|d'accord|yep|yeah|carr[ée]ment|fais.le|absolument)\b/i.test(lower) || lower === 'oui' || lower === 'ouais';
    const no = /^(non|nan|annule|oublie|laisse|stop|pas|surtout\s*pas)\b/i.test(lower);
    const pending = session.pendingCommand;
    if (yes && pending) {
      session.state = 'idle';
      session.pendingCommand = null;
      await saveSession(from, session);
      const { detectAndHandleCommand } = require('./commands');
      await detectAndHandleCommand(from, pending);
    } else if (no) {
      session.state = 'idle';
      session.pendingCommand = null;
      await saveSession(from, session);
      await sendTextMessage(from, "C'est annulé.").catch(() => {});
    } else {
      // Ni oui ni non clair → redemander
      await sendTextMessage(from, "J'ai pas capté. Tu confirmes ou pas ?").catch(() => {});
    }
    return;
  }

  // Attente du ressenti pré-CR : le vocal ne doit pas lancer une nouvelle génération
  if (session.state === 'attente_score_pre_cr') {
    const { isExitCancel } = require('./cr-modification');
    if (isExitCancel(transcript)) {
      session.state = 'idle';
      session.pendingCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "Oublié.").catch(() => {});
      return;
    }
    const { sendQuickReplyButtons } = require('./client');
    await sendTextMessage(from, "Il me faut ton ressenti avant de rédiger. Coup de cœur, intéressé ou pas convaincu ?").catch(() => {});
    await sendQuickReplyButtons(from, 'Quel est ton ressenti sur cet acquéreur ?', [
      { id: 'prescore_9', title: '🎯 Coup de cœur' },
      { id: 'prescore_6', title: '👍 Intéressé' },
      { id: 'prescore_3', title: '😐 Pas convaincu' },
    ]).catch(() => {});
    return;
  }

  // État post_cr : classifier avant d'envoyer en modification
  if (session.state === 'post_cr') {
    const { handleCRModification, isPostCrExpired, isExitOk, isExitCancel, isAccidentalClick } = require('./cr-modification');
    const { classifyIntent } = require('./intent-classifier');
    if (isPostCrExpired(session)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
    } else if (isAccidentalClick(transcript)) {
      session.lastCR = { ...session.lastCR, timestamp: Date.now() };
      await saveSession(from, session);
      await sendTextMessage(from, "Pas de souci, on garde le CR tel quel.").catch(() => {}); return;
    } else if (isExitOk(transcript)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "C'est noté.").catch(() => {}); return;
    } else if (isExitCancel(transcript)) {
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
      await sendTextMessage(from, "Oublié.").catch(() => {}); return;
    } else if (session.modificationExplicite) {
      session.modificationExplicite = false;
      await saveSession(from, session);
      await handleCRModification(from, transcript, session); return;
    } else {
      const { intent } = await classifyIntent(transcript, from);
      console.log(`[ROUTE] post_cr vocal classifier: ${intent}`);
      if (intent === 'modification_cr' || intent === 'correction_cr') {
        await handleCRModification(from, transcript, session); return;
      }
      session.state = 'idle'; session.lastCR = null;
      await saveSession(from, session);
    }
  }

  // Routing par intent (cr_visite, question_dossier, commande, question_generale, conversation)
  await routeByIntent(from, transcript);
}

/**
 * Garde anti-blocage autour de handleAudioMessage :
 *  - skip si un audio est déjà en cours pour ce `from` (anti-réentrance)
 *  - timeout 90s sur le pipeline complet
 *  - reset session.state='idle' sur timeout pour ne pas piéger l'utilisateur dans un état mort
 */
async function handleAudioMessageGuarded(msg) {
  const from = msg.from;
  if (_audioInFlight.has(from)) {
    console.warn(`[WhatsApp] ⏸️ Audio déjà en cours pour ${from} — message ignoré`);
    // Ne pas ignorer EN SILENCE : l'utilisateur croirait sa dictée prise en compte.
    sendTextMessage(from, '⏳ Je traite encore ton vocal précédent — renvoie celui-ci dans un instant.').catch(() => {});
    return;
  }
  _audioInFlight.add(from);
  try {
    await withTimeout(handleAudioMessage(msg), AUDIO_HANDLER_TIMEOUT_MS, 'handleAudioMessage');
  } catch (err) {
    if (err && typeof err.message === 'string' && err.message.startsWith('Timeout')) {
      console.error(`[WhatsApp] ⏱️ ${err.message} — reset session pour ${from}`);
      try {
        const session = await getSession(from);
        session.state = 'idle';
        await saveSession(from, session);
      } catch (e) {
        console.warn('[WhatsApp] Reset session après timeout échoué:', e.message);
      }
      await sendTextMessage(from, "Le traitement de ton vocal a pris trop de temps. Réessaie.").catch(() => {});
    }
    throw err;
  } finally {
    _audioInFlight.delete(from);
  }
}

/**
 * GET /webhook/whatsapp — Vérification Meta (challenge)
 */
router.get('/webhook/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) {
    console.log('[WhatsApp] ✓ Webhook vérifié');
    return res.status(200).type('text/plain').send(challenge);
  }

  console.warn('[WhatsApp] ✗ Vérification échouée — token invalide');
  return res.status(403).json({ error: 'Forbidden' });
});

/**
 * POST /webhook/whatsapp — Réception messages entrants
 * Toujours répondre 200 (Meta rééssaie si non-200)
 */
router.post('/webhook/whatsapp', async (req, res) => {
  if (!verifyWebhookSignature(req)) {
    console.warn('[WhatsApp] ✗ Signature webhook invalide');
    return res.status(403).json({ error: 'Invalid signature' });
  }

  const body = req.body;
  console.log('[WhatsApp] 📩 Webhook reçu');

  // Répondre 200 immédiatement (Meta timeout à 15s)
  res.sendStatus(200);

  // Extraire le message si présent
  const entry = body?.entry;
  if (!entry || !Array.isArray(entry) || entry.length === 0) {
    console.log('[WhatsApp] Ping vide (pas d\'entry)');
    return;
  }

  const changes = entry[0]?.changes;
  if (!changes || !Array.isArray(changes) || changes.length === 0) {
    console.log('[WhatsApp] Entry sans changes');
    return;
  }

  const value = changes[0]?.value;
  const messages = value?.messages;
  if (!messages || messages.length === 0) {
    console.log('[WhatsApp] Pas de message (status update ou autre)');
    return;
  }

  const msg = messages[0];
  const messageId = msg.id;
  const from = msg.from;
  const type = msg.type;

  apiTracker.track('whatsapp', { received: true });
  // Anti-doublon persistant (Supabase upsert atomique, survit au restart Railway)
  if (messageId && await isMessageDuplicate(messageId)) {
    console.log(`[WhatsApp] Doublon ignoré: ${messageId}`);
    return;
  }

  if (type === 'audio') {
    handleAudioMessageGuarded(msg).catch((err) =>
      errorLog.log('whatsapp', err),
    );
    return;
  }

  if (type === 'interactive') {
    const buttonId = msg.interactive?.button_reply?.id;
    if (buttonId) {
      handleButtonReply(from, buttonId).catch((err) =>
        errorLog.log('whatsapp', err),
      );
      return;
    }
    // Sélection dans une LISTE interactive (list_reply ≠ button_reply) : liens Snapss
    // (« lien_* » → renvoie l'URL/code brut, snapss/liens.js). Le sprint n'est pas touché.
    const listReplyId = msg.interactive?.list_reply?.id;
    if (listReplyId) {
      (async () => {
        const { handleLienListReply } = require('../snapss/liens');
        if (await handleLienListReply(from, listReplyId)) return;
        console.log(`[WhatsApp] list_reply non gérée de ${from}: ${listReplyId}`);
      })().catch((err) => errorLog.log('whatsapp', err));
      return;
    }
    console.log(`[WhatsApp] Interactive non-bouton de ${from}:`, JSON.stringify(msg.interactive));
    return;
  }

  // Messages texte — slash commands d'abord, pré-filtre déterministe, puis machine à états
  if (type === 'text') {
    const textBody = msg.text?.body;
    if (textBody) {
      (async () => {
        const { getSession } = require('./flows');
        const cleaned = textBody.trim();
        console.log('[CALLS DEBUG] textBody:', JSON.stringify(textBody));
        console.log('[CALLS DEBUG] cleaned:', JSON.stringify(cleaned));
        // /appel ou appel → arme l'attente d'un audio d'appel commercial
        if (/^\/?\bappel\b/i.test(cleaned)) {
          await handleAppelCommand(from);
          return;
        }
        // /qualification → arme l'attente du vocal
        if (/^\/qualification\b/i.test(cleaned)) {
          const session = await getSession(from);
          session.state = 'attente_qualification_vocal';
          await saveSession(from, session);
          await sendTextMessage(from, "OK, envoie ton vocal de qualification.").catch(() => {});
          return;
        }
        // /lead → arme l'attente du vocal Lead Intake
        if (/^\/lead\b/i.test(cleaned)) {
          const session = await getSession(from);
          session.state = 'attente_lead_vocal';
          await saveSession(from, session);
          await sendTextMessage(from, "OK envoie ton vocal de qualification du lead entrant.").catch(() => {});
          return;
        }
        const session = await getSession(from);
        // Une commande recap/promo (mot-cle present) PRIME sur toute confirmation en cours :
        // evite qu'un "recap pour ..." soit avale comme un nom d'entreprise par la
        // confirmation de lead post-appel (et parte en boucle). handleRedactionCommand
        // se garde lui-meme (TRIGGER_RE) et renvoie false si ce n'est pas une commande.
        // EXCEPTION : pendant un flux tunnel actif (attente du vocal Répondu, question recap, boucle
        // de retouche), un texte contenant « recap » est une réponse au flux EN COURS (« rends le
        // recap plus court », « oui recap ») — pas une nouvelle commande. La préemption rédaction est
        // suspendue (sinon generateAndSend, sur match exact, écraserait l'état tunnel via
        // attente_retouche_redaction et le sprint resterait orphelin). handleTunnelText gère ces états.
        const TUNNEL_STATES = ['attente_vocal_repondu', 'tunnel_attente_recap', 'tunnel_retouche_recap'];
        if (!TUNNEL_STATES.includes(session.state)) {
          if (await handleRedactionCommand(from, cleaned)) return;
        }
        // CR HORS TUNNEL (« cr [lead] », tâche 4) : cible un lead puis rattache le vocal suivant
        // SANS matching. AVANT le tunnel et le catch-all (sinon l'état attente_vocal_cr partirait
        // en legacy). Ne préempte jamais une boucle en cours (le module guide au lieu de casser).
        const { handleCrText } = require('../snapss/cr-libre');
        if (await handleCrText(from, cleaned)) return;
        // Commande « lien » (mot seul, 2026-07-27) : liste des liens Snapss (essai/Stripe/promo).
        // AVANT le tunnel : marche pendant un sprint, une attente de vocal, ou au repos — envoyer
        // un lien ne touche jamais à l'état en cours. « c'est quoi le lien … » part à l'agent.
        const { handleLienText } = require('../snapss/liens');
        if (await handleLienText(from, cleaned)) return;
        // Tunnel d'appels : « go [N] », demande de nombre, reprise, oui/non du recap, boucle retouche.
        // AVANT le catch-all « état actif » ci-dessous (sinon les états tunnel partent en legacy).
        if (await handleTunnelText(from, cleaned)) return;
        // Confirmation du lead apres analyse d'un appel (matching → wiring prospect_id)
        if (session.state === 'attente_confirmation_lead') {
          if (await handleLeadConfirmation(from, cleaned)) return;
        }
        // Reponse a une demande de brouillon en attente (oui / non / numero)
        if (session.state === 'attente_redaction') {
          if (await handleRedactionReply(from, cleaned)) return;
        }
        // Retouche du dernier brouillon : remarque d'Arthur sans mot-cle recap/promo → on regenere.
        if (session.state === 'attente_retouche_redaction') {
          if (await handleRedactionRetouche(from, cleaned)) return;
        }
        // Désambiguïsation de lead posée par l'agent (chercher_lead/fiche_lead/mettre_a_jour_crm) :
        // numéro → reprise de l'action avec le lead choisi, « non » → annulation, autre texte →
        // question abandonnée et routing normal (le handler re-vérifie l'état frais lui-même).
        if (session.state === 'agent_disambiguate') {
          const { handleDisambiguationReply } = require('../snapss/disambiguation');
          if (await handleDisambiguationReply(from, cleaned)) return;
        }
        // ⭐ PIVOT AGENT (2026-07-24, flag IMMOS_AGENT=on — défaut off = cascade historique
        // intacte) : l'agent conversationnel (snapss/agent.js, Groq 70b + outils) prend TOUT le
        // texte en repos — il remplace l'assistant à intents et le fallback « J'ai pas capté »
        // plus bas. Les handlers AU-DESSUS gardent la main (commandes exactes recap/cr/go/stop à
        // zéro latence, flux en cours) ; la salutation pure est re-déléguée à rdv-greeting par
        // l'agent lui-même ; l'état agent_confirm_crm (confirmation d'écriture CRM proposée par
        // l'agent) est possédé par l'agent, d'où le placement AVANT le catch-all « état actif ».
        {
          const { handleAgentText } = require('../snapss/agent');
          if (await handleAgentText(from, cleaned)) return;
        }
        // Si état actif → pas de pré-filtre, on respecte le flow
        if (session.state && session.state !== 'idle') {
          await handleTextMessage(from, textBody);
          return;
        }
        // Salutation ("bonjour immos") → briefing des RDV du jour du closer (F1c). Idle uniquement,
        // AVANT l'assistant : une pure salutation n'a pas d'intent snapss et partirait au fallback.
        const { handleGreetingBrief } = require('../snapss/rdv-greeting');
        if (await handleGreetingBrief(from, cleaned)) return;
        // Assistant snapss ("brief", "nouveaux ?", "mon boss a rajouté des leads ?",
        // "fiche X", questions libres closing) — session idle uniquement : ne
        // court-circuite jamais un flow en cours (confirmation lead, CR, score…)
        const { tryHandleSnapssMessage } = require('../snapss/assistant');
        if (await tryHandleSnapssMessage(from, textBody, messageId)) return;
        // Fall-through : aucun chemin Snapss (ni l'assistant) n'a capté ce texte. On NE le
        // passe PLUS au pré-filtre d'intention immo legacy (tryHandleByRules →
        // query.js/commands.js → table `acquereurs` → « acquéreur non trouvé »). Message
        // Snapss neutre à la place. Le code legacy reste en place, juste court-circuité ici.
        await sendTextMessage(from, "J'ai pas capté. Pour un recap tape « recap [nom] [entreprise] », pour une offre « promo [nom] [entreprise] », ou dicte un vocal après un appel.").catch(() => {});
      })().catch((err) => errorLog.log('whatsapp', err));
    }
    return;
  }

  // Autres types : log seulement
  let content = null;
  if (type === 'button') {
    content = msg.button?.text || msg.button?.payload;
  } else {
    content = `[${type}] ${JSON.stringify(msg[type] || {})}`;
  }

  console.log(`[WhatsApp] Message de ${from} — type: ${type} — contenu: ${content}`);
});

module.exports = router;
