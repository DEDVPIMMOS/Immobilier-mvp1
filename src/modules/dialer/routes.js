/**
 * dialer/routes.js — Webhooks Twilio + déclenchement d'appel depuis le CRM
 *
 * POST /webhooks/twilio/voice        (public, signé Twilio) — TwiML : bridge lead ↔ closer
 * POST /webhooks/twilio/call-status  (public, signé Twilio) — statuts + AMD + enregistrement
 * POST /api/calls/initiate           (X-Admin-Secret)       — lance un appel vers un lead
 * GET  /api/health/dialer            (X-Admin-Secret)       — état de la config + volumétrie
 */

'use strict';

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { requireAdmin } = require('../../shared/middleware');
const dialer = require('./twilio');
const { processCallRecording, handleFinalCallStatus } = require('./call-intelligence');

// Twilio poste en application/x-www-form-urlencoded (le JSON global ne suffit pas)
router.use('/webhooks/twilio', express.urlencoded({ extended: false }));

// Signature X-Twilio-Signature : requise en prod, tolérée absente en dev (pattern WhatsApp)
function requireTwilioSignature(req, res, next) {
  if (dialer.verifyWebhookSignature(req)) return next();
  console.error('[DIALER] ✗ signature Twilio invalide —', req.originalUrl);
  return res.status(403).send('Forbidden');
}

/** TwiML exécuté quand le lead décroche : on bridge vers le closer. */
router.post('/webhooks/twilio/voice', requireTwilioSignature, (req, res) => {
  const closer = dialer.normalizePhoneNumber(req.query.closer) ||
    dialer.normalizePhoneNumber(process.env.TWILIO_CLOSER_NUMBER);

  const VoiceResponse = require('twilio').twiml.VoiceResponse;
  const twiml = new VoiceResponse();
  if (closer) {
    // answerOnBridge : le lead entend une tonalité (pas un silence) tant que le closer n'a pas décroché
    const d = twiml.dial({ callerId: req.body.From || undefined, answerOnBridge: true, timeout: 25 });
    d.number(closer);
  } else {
    twiml.hangup();
  }
  res.type('text/xml').send(twiml.toString());
});

/**
 * Webhook unique statuts d'appel : reçoit les status callbacks, le résultat AMD
 * async et le recording callback. Répond 200 IMMÉDIATEMENT, traite ensuite
 * (pattern webhook WhatsApp du projet — ne jamais traiter avant de répondre).
 */
router.post('/webhooks/twilio/call-status', requireTwilioSignature, (req, res) => {
  res.sendStatus(200);

  const p = req.body || {};
  const callSid = p.CallSid;
  if (!callSid) return;

  setImmediate(async () => {
    try {
      // 1) Enregistrement prêt → pipeline transcription + analyse
      if (p.RecordingUrl && (p.RecordingStatus === 'completed' || !p.RecordingStatus)) {
        if (supabase) {
          const patch = { recording_url: p.RecordingUrl, updated_at: new Date().toISOString() };
          const recDur = parseInt(p.RecordingDuration, 10);
          if (!Number.isNaN(recDur)) patch.duration_seconds = recDur;
          await supabase.from('calls').update(patch).eq('call_sid', callSid);
        }
        await processCallRecording(callSid, p.RecordingUrl);
        return;
      }

      // 2) Résultat AMD async (AnsweredBy sans statut final)
      if (p.AnsweredBy && !p.CallStatus) {
        if (supabase) {
          await supabase.from('calls')
            .update({ answered_by: p.AnsweredBy, updated_at: new Date().toISOString() })
            .eq('call_sid', callSid);
        }
        if (p.AnsweredBy.startsWith('machine')) {
          console.log(`[DIALER] 🤖 Répondeur détecté sur ${callSid} (${p.AnsweredBy})`);
        }
        return;
      }

      // 3) Statut final de l'appel (completed / busy / no-answer / failed / canceled)
      if (p.CallStatus) await handleFinalCallStatus(callSid, p);
    } catch (err) {
      console.error('[DIALER] webhook call-status :', err.message);
    }
  });
});

/**
 * POST /api/calls/initiate — body { leadId, closerNumber? }
 * Récupère le numéro du lead (table prospects), lance l'appel, trace en base.
 */
router.post('/api/calls/initiate', requireAdmin, async (req, res) => {
  try {
    if (!dialer.isConfigured()) {
      return res.status(503).json({ error: 'Dialer non configuré — variables manquantes : ' + dialer.missingVars().join(', ') });
    }
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });

    const { leadId, closerNumber } = req.body || {};
    if (!leadId) return res.status(400).json({ error: 'leadId requis.' });

    const { data: lead, error } = await supabase
      .from('prospects')
      .select('id, telephone, nom_contact, nom_entreprise, statut')
      .eq('id', leadId)
      .single();
    if (error || !lead) return res.status(404).json({ error: 'Lead introuvable : ' + leadId });
    if (!lead.telephone) return res.status(400).json({ error: 'Lead sans numéro de téléphone.' });

    const { callSid, to, from } = await dialer.initiateCall(lead.telephone, { closerNumber });

    const { error: insErr } = await supabase.from('calls').insert({
      lead_id: lead.id,
      call_sid: callSid,
      phone_number: to,
      from_number: from,
      processing_status: 'initie',
    });
    if (insErr) console.error('[DIALER] insert calls KO :', insErr.message); // l'appel est déjà parti — on ne casse pas la réponse

    return res.json({
      ok: true,
      callSid,
      to,
      from,
      lead: { id: lead.id, nom: lead.nom_contact, entreprise: lead.nom_entreprise },
    });
  } catch (err) {
    console.error('[DIALER] initiate :', err.message);
    return res.status(500).json({ error: err.message });
  }
});

/** GET /api/health/dialer — config + volumétrie 24h (monitoring, pattern /api/health/*). */
router.get('/api/health/dialer', requireAdmin, async (_req, res) => {
  const out = {
    configured: dialer.isConfigured(),
    missing: dialer.missingVars(),
    webhook_base: dialer.webhookBaseUrl(),
    closer_configured: Boolean(process.env.TWILIO_CLOSER_NUMBER),
    llm: process.env.DIALER_LLM === 'claude' && process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'groq',
  };
  if (supabase) {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data } = await supabase.from('calls').select('processing_status').gte('created_at', since);
    out.calls_24h = (data || []).reduce((acc, r) => {
      acc[r.processing_status] = (acc[r.processing_status] || 0) + 1;
      return acc;
    }, {});
  }
  res.json(out);
});

module.exports = router;
