/**
 * intake.js — Webhook Postmark Inbound "ImmOS Radar"
 *
 * Flow  : Postmark Inbound POST → verify HMAC → parse Groq → dedup → INSERT acquereurs
 *         + timeline_events (type='lead_intake') → Resend reply avec lien wa.me
 *
 * Cible : < 30s entre réception email et reply envoyé.
 *
 * Routes :
 *   POST /leads/intake         — webhook Postmark (HMAC-SHA256 comme WhatsApp)
 *   GET  /leads/intake/health  — health check
 *
 * rawBody : capturé localement par express.json({verify}) scopé à ce router —
 *           server.js n'est pas touché.
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();

const { supabase } = require('../../shared/supabase');
const errorLog = require('../../shared/error-logger');
const { extractLead, isPortalNoReply, isValidEmail } = require('./parser');
const { sendReplyEmail } = require('./reply');
const { scoreLead } = require('./scoring');
const { notifyAgentOfNewLead } = require('./notify-agent');
const { findBiensForAcquereur } = require('../matchmaker/matcher');

/**
 * Pipeline post-persist : score lead, matchmaker biens, notif agent.
 * Isolé dans un try/catch pour ne jamais bloquer le reply email.
 */
async function runPostPersistPipeline(fiche, persist, canal) {
  let scoreInfo = null;
  let matches = { fort: [], moyen: [] };
  try {
    scoreInfo = scoreLead(fiche);
  } catch (err) { console.warn('[LEADS] scoreLead:', err.message); }

  try {
    const acqForMatch = {
      id: persist.acquereur_id,
      prix_max: fiche.budget_estime,
      prix_ideal: null,
      profil_social: {},
      dealbreakers: fiche.frein_principal ? [fiche.frein_principal] : [],
      intention_score: scoreInfo?.score ?? null,
    };
    matches = await findBiensForAcquereur(acqForMatch, null);
  } catch (err) { console.warn('[LEADS] matchmaker:', err.message); }

  try {
    await notifyAgentOfNewLead({ fiche, persist, scoreInfo, matches, canal });
  } catch (err) { console.warn('[LEADS] notifyAgent:', err.message); }

  return { scoreInfo, matches };
}

const rawBodyJson = express.json({
  limit: '2mb',
  verify: (req, _res, buf) => { req.rawBody = buf; },
});

/**
 * Vérifie la signature HMAC-SHA256 du rawBody.
 * Header : X-Postmark-Signature (format "sha256=..." ou brut hex).
 * Dev (pas de POSTMARK_INBOUND_SECRET) : skip pour faciliter les tests locaux.
 * Prod (NODE_ENV=production) : secret obligatoire, sinon rejet.
 */
function verifyPostmarkSignature(req) {
  const secret = process.env.POSTMARK_INBOUND_SECRET;
  const isProd = process.env.NODE_ENV === 'production';
  if (!secret) {
    if (isProd) {
      console.error('[LEADS] ✗ POSTMARK_INBOUND_SECRET absent en production — webhook rejeté');
      return false;
    }
    return true;
  }
  const sigHeader = req.headers['x-postmark-signature'] || req.headers['x-hub-signature-256'];
  if (!sigHeader || !req.rawBody) return false;

  const expectedHex = crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  const expected = 'sha256=' + expectedHex;
  const received = String(sigHeader).startsWith('sha256=') ? String(sigHeader) : 'sha256=' + String(sigHeader);

  try {
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

/**
 * Idempotence : retourne l'id d'un event existant si même (email + bien_reference)
 * ou même (email + subject) a déjà été reçu.
 */
async function findDuplicate(fiche, subject) {
  if (!supabase || !fiche.email) return null;

  let q = supabase.from('timeline_events')
    .select('id')
    .eq('type', 'lead_intake')
    .eq('ia_analyse->>email', fiche.email);

  if (fiche.bien_reference) {
    q = q.eq('ia_analyse->>bien_reference', fiche.bien_reference);
  } else if (subject) {
    q = q.eq('ia_analyse->>subject', subject);
  }

  const { data, error } = await q.limit(1);
  if (error) {
    console.warn('[LEADS] dedup query error:', error.message);
    return null;
  }
  return data && data.length > 0 ? data[0].id : null;
}

async function findExistingAcquereur(fiche) {
  if (!supabase) return null;
  const ors = [];
  if (fiche.email) ors.push(`email.eq.${fiche.email}`);
  if (fiche.telephone) ors.push(`telephone.eq.${fiche.telephone}`);
  if (ors.length === 0) return null;

  const { data, error } = await supabase
    .from('acquereurs')
    .select('id, nom, email, telephone')
    .or(ors.join(','))
    .limit(1);
  if (error) { console.warn('[LEADS] findExisting:', error.message); return null; }
  return data && data.length > 0 ? data[0] : null;
}

async function mergeAcquereur(existingId, fiche) {
  const patch = {};
  if (fiche.nom) patch.nom = fiche.nom;
  if (fiche.email) patch.email = fiche.email;
  if (fiche.telephone) patch.telephone = fiche.telephone;
  if (fiche.budget_estime) patch.prix_max = fiche.budget_estime;
  if (fiche.message) patch.verbatim_prix = fiche.message.slice(0, 2000);
  if (Object.keys(patch).length === 0) return;
  const { error } = await supabase.from('acquereurs').update(patch).eq('id', existingId);
  if (error) console.warn('[LEADS] merge update:', error.message);
}

async function persistLead(fiche, subject, rawEmailText) {
  if (!supabase) throw new Error('Supabase non configuré');

  const existing = await findExistingAcquereur(fiche);
  const merged = !!existing;
  let acqId;

  if (existing) {
    acqId = existing.id;
    await mergeAcquereur(acqId, fiche);
  } else {
    const acqPayload = {
      nom: fiche.nom,
      email: fiche.email,
      telephone: fiche.telephone,
      prix_max: fiche.budget_estime,
      statut_suivi: 'nouveau',
      agent_id: null,
      verbatim_prix: fiche.message ? fiche.message.slice(0, 2000) : null,
    };
    const { data: acq, error: acqErr } = await supabase
      .from('acquereurs')
      .insert(acqPayload)
      .select('id')
      .single();
    if (acqErr) throw new Error('INSERT acquereur: ' + acqErr.message);
    acqId = acq.id;
  }

  const eventPayload = {
    type: 'lead_intake',
    acquereur_id: acqId,
    agent_id: null,
    source: fiche.portail_source || 'email',
    contenu: String(rawEmailText || '').slice(0, 4000),
    ia_analyse: { ...fiche, subject: subject || null, merged },
    note: merged
      ? `Lead ${fiche.portail_source || 'email'} — dossier mis à jour (existait sous "${existing.nom || '?'}")`
      : `Lead ${fiche.portail_source || 'email'}${fiche.bien_adresse ? ' — ' + fiche.bien_adresse : ''}`,
  };

  const { error: evErr } = await supabase.from('timeline_events').insert(eventPayload);
  if (evErr) {
    errorLog.log('leads-intake', new Error('timeline_event INSERT: ' + evErr.message));
  }

  return { acquereur_id: acqId, merged, existing_nom: existing?.nom || null };
}

router.get('/leads/intake/health', (_req, res) => {
  res.json({
    ok: true,
    resend: !!process.env.RESEND_API_KEY,
    postmark_secret: !!process.env.POSTMARK_INBOUND_SECRET,
    agent_phone: !!process.env.AGENT_PHONE,
    leads_domain: !!process.env.LEADS_EMAIL_DOMAIN,
    time: new Date().toISOString(),
  });
});

const SAMPLE_SUBJECT = 'Demande de visite — 15 rue Daguerre, Paris 14e';
const SAMPLE_FROM = 'jean.dupont@example.com';
const SAMPLE_BODY = [
  'Bonjour,',
  '',
  'Je suis Jean Dupont, je recherche un appartement à Paris 14e.',
  'Votre annonce pour le 15 rue Daguerre (réf. SL-12345) m\'intéresse beaucoup.',
  'Mon budget est de 650 000 €.',
  'Je peux être joint au 06 12 34 56 78.',
  '',
  'Cordialement,',
  'Jean Dupont',
  '',
  '---',
  'Cet email vous a été envoyé depuis SeLoger.com',
].join('\n');

/**
 * GET /leads/intake/test — simulateur dev-only (404 en prod)
 *
 * Query params :
 *   ?subject / ?from / ?body : override du payload échantillon
 *   ?dry=1   : parse seulement, pas d'INSERT ni reply
 *   ?reply=1 : envoie réellement le reply Resend (default: skip pour éviter spam)
 *
 * Par défaut : parse Groq + INSERT acquereurs + timeline_events, mais pas de reply.
 */
router.get('/leads/intake/test', async (req, res) => {
  if (process.env.NODE_ENV !== 'development') {
    return res.status(404).json({ error: 'Not found' });
  }

  const subject = req.query.subject || SAMPLE_SUBJECT;
  const fromEmail = req.query.from || SAMPLE_FROM;
  const textBody = req.query.body || SAMPLE_BODY;
  const dry = req.query.dry === '1';
  const doReply = req.query.reply === '1';

  const rawEmailText = `From: ${fromEmail}\nSubject: ${subject}\n\n${textBody}`;
  const t0 = Date.now();

  try {
    const fiche = await extractLead(subject, textBody);

    if (!fiche.email && fromEmail && isValidEmail(fromEmail) && !isPortalNoReply(fromEmail)) {
      fiche.email = String(fromEmail).toLowerCase();
    }

    if (dry) {
      return res.json({
        ok: true, mode: 'dry', fiche, elapsed_ms: Date.now() - t0,
      });
    }

    const dupId = await findDuplicate(fiche, subject);
    if (dupId) {
      return res.json({
        ok: true, mode: 'duplicate', duplicate_event_id: dupId, fiche,
        elapsed_ms: Date.now() - t0,
      });
    }

    const persist = await persistLead(fiche, subject, rawEmailText);
    const { scoreInfo, matches } = await runPostPersistPipeline(fiche, persist, 'email');

    let reply = { sent: false, reason: 'skipped (pass ?reply=1 pour envoyer)' };
    if (doReply) {
      try {
        reply = await sendReplyEmail(fiche);
      } catch (err) {
        reply = { sent: false, error: err.message };
      }
    }

    res.json({
      ok: true, mode: 'full',
      acquereur_id: persist.acquereur_id, merged: persist.merged, existing_nom: persist.existing_nom,
      score: scoreInfo,
      matches: { fort: matches.fort.length, moyen: matches.moyen.length },
      fiche, reply,
      elapsed_ms: Date.now() - t0,
    });
  } catch (err) {
    res.status(500).json({ error: err.message, stack: err.stack?.split('\n').slice(0, 3) });
  }
});

router.post('/leads/intake', rawBodyJson, async (req, res) => {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const rl = req.app.locals.rateLimit;
  if (rl && rl(`leads_intake:${ip}`, 30, 60 * 1000)) {
    return res.status(429).json({ error: 'Rate limit' });
  }

  if (!verifyPostmarkSignature(req)) {
    console.warn('[LEADS] ✗ Signature HMAC invalide');
    return res.status(403).json({ error: 'Invalid signature' });
  }

  const body = req.body || {};
  const subject = body.Subject || body.subject || '';
  const textBody = body.TextBody || body.text || body.StrippedTextReply || '';
  const htmlBody = body.HtmlBody || body.html || '';
  const fromEmail = body.FromFull?.Email || body.From || '';

  if (!subject && !textBody && !htmlBody) {
    return res.status(400).json({ error: 'Empty payload' });
  }

  const emailTextForGroq = textBody || String(htmlBody).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const rawEmailText = `From: ${fromEmail}\nSubject: ${subject}\n\n${emailTextForGroq}`;

  // Répondre 200 immédiatement (Postmark timeout 10s)
  res.status(200).json({ ok: true });

  // Traitement asynchrone
  (async () => {
    const t0 = Date.now();
    let fiche;
    try {
      fiche = await extractLead(subject, emailTextForGroq);
    } catch (err) {
      errorLog.log('leads-intake', new Error('extractLead: ' + err.message));
      return;
    }

    // Fallback email prospect : le parser peut ne pas l'avoir trouvé dans le corps,
    // mais FromFull.Email le donne si ce n'est pas un noreply portail.
    if (!fiche.email && fromEmail && isValidEmail(fromEmail) && !isPortalNoReply(fromEmail)) {
      fiche.email = String(fromEmail).toLowerCase();
    }

    try {
      const dupId = await findDuplicate(fiche, subject);
      if (dupId) {
        console.log(`[LEADS] Doublon ignoré (event ${dupId}) — ${fiche.email || '?'}`);
        return;
      }
    } catch (err) {
      console.warn('[LEADS] dedup check fail:', err.message);
    }

    let persist;
    try {
      persist = await persistLead(fiche, subject, rawEmailText);
      const tag = persist.merged ? 'Merge' : 'Acquéreur';
      console.log(`[LEADS] ✓ ${tag} ${persist.acquereur_id} — ${fiche.nom || '?'} (${fiche.portail_source || '?'}) en ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (err) {
      errorLog.log('leads-intake', new Error('persist: ' + err.message));
      return;
    }

    await runPostPersistPipeline(fiche, persist, 'email');

    try {
      const result = await sendReplyEmail(fiche);
      if (result.sent) {
        console.log(`[LEADS] ✓ Reply → ${fiche.email} (${result.id}) total ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } else {
        console.log(`[LEADS] Reply skip: ${result.reason}`);
      }
    } catch (err) {
      errorLog.log('leads-intake', new Error('reply: ' + err.message));
    }
  })().catch((err) => errorLog.log('leads-intake', err));
});

module.exports = router;
