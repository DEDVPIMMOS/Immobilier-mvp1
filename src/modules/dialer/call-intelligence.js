/**
 * dialer/call-intelligence.js — Pipeline post-appel
 * Enregistrement Twilio → transcription Deepgram (diarisée) → analyse LLM →
 * table calls + mise à jour du prospect.
 *
 * LLM : Groq llama-3.3-70b par défaut (standard du repo, clé déjà en prod).
 * Anthropic en OPT-IN explicite (DIALER_LLM=claude + ANTHROPIC_API_KEY) — jamais
 * par défaut : règle anti-facturation du projet (voir lib/claudeSubprocess.js).
 */

'use strict';

const { supabase } = require('../../shared/supabase');
const apiTracker = require('../../shared/api-tracker');
const { recordingAuthHeader } = require('./twilio');
const { buildCallSummaryPrompt, STATUTS_APPEL, STATUT_TO_PIPELINE } = require('./prompts');

// Anti-réentrance : un seul traitement par callSid à la fois (le webhook
// call-status et le recordingStatusCallback peuvent tous deux déclencher).
const _inFlight = new Set();

/** Télécharge l'enregistrement Twilio en mp3 (Basic auth, 3 tentatives). */
async function downloadRecording(recordingUrl) {
  const url = recordingUrl.endsWith('.mp3') ? recordingUrl : recordingUrl + '.mp3';
  let lastErr;
  for (let i = 0; i < 3; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2000 * i));
    try {
      const res = await fetch(url, {
        headers: { Authorization: recordingAuthHeader() },
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length === 0) throw new Error('enregistrement vide');
      return buffer;
    } catch (err) {
      lastErr = err;
      console.warn(`[DIALER] download tentative ${i + 1}/3 échouée : ${err.message}`);
    }
  }
  throw new Error('Téléchargement enregistrement Twilio : ' + lastErr.message);
}

/**
 * Transcription Deepgram nova-2 FR avec diarize (deux speakers : closer/prospect).
 * Même pattern que le service Deepgram existant (src/shared/transcription.js),
 * mais sur buffer + utterances pour produire "Speaker 0/1 :" ligne par ligne.
 */
async function transcribeCallRecording(buffer) {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error('DEEPGRAM_API_KEY manquant.');

  const url = new URL('https://api.deepgram.com/v1/listen');
  url.searchParams.set('model', 'nova-2');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('diarize', 'true');
  url.searchParams.set('utterances', 'true');

  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'audio/mpeg' },
    body: buffer,
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) throw new Error('Deepgram: ' + (await res.text()));

  const data = await res.json();
  try { apiTracker.track('deepgram', { seconds: data?.metadata?.duration || 0 }); } catch (_) {}

  const utterances = data?.results?.utterances;
  if (Array.isArray(utterances) && utterances.length > 0) {
    return utterances
      .map((u) => `Speaker ${u.speaker} : ${(u.transcript || '').trim()}`)
      .filter((l) => !l.endsWith(': '))
      .join('\n');
  }
  // Fallback sans diarisation exploitable
  return (data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '').trim();
}

/** Extrait le premier objet JSON d'une réponse LLM (pattern src/shared/llm.js). */
function extractJson(raw) {
  const match = (raw || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch (_) { return null; }
}

/** Valide/normalise la sortie LLM vers le schéma attendu. */
function sanitizeAnalysis(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const statut = STATUTS_APPEL.includes(parsed.statut) ? parsed.statut : null;
  const dateOk = typeof parsed.date_rappel_suggeree === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date_rappel_suggeree);
  return {
    statut,
    objections: Array.isArray(parsed.objections) ? parsed.objections.map(String).slice(0, 10) : [],
    resume: typeof parsed.resume === 'string' ? parsed.resume.slice(0, 2000) : null,
    prochaine_action: typeof parsed.prochaine_action === 'string' ? parsed.prochaine_action.slice(0, 1000) : null,
    date_rappel_suggeree: dateOk ? parsed.date_rappel_suggeree : null,
  };
}

async function analyzeWithGroq(prompt) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY manquant.');
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      max_tokens: 800,
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('Groq: ' + (await res.text()));
  const data = await res.json();
  try { apiTracker.track('groq', {}); } catch (_) {}
  return data.choices?.[0]?.message?.content || '';
}

// Opt-in uniquement (DIALER_LLM=claude). Modèle : claude-sonnet-4-6 — remplaçant
// officiel de claude-sonnet-4-20250514 (déprécié, retrait juin 2026).
async function analyzeWithClaude(prompt) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY manquant.');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('Anthropic: ' + (await res.text()));
  const data = await res.json();
  try {
    apiTracker.track('anthropic', {
      tokens_in: data?.usage?.input_tokens || 0,
      tokens_out: data?.usage?.output_tokens || 0,
    });
  } catch (_) {}
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (!text) throw new Error('Anthropic: réponse vide (stop_reason=' + data.stop_reason + ')');
  return text;
}

/** Analyse la transcription → { analysis, provider }. */
async function analyzeTranscript(transcript) {
  const prompt = buildCallSummaryPrompt(transcript);
  const useClaude = process.env.DIALER_LLM === 'claude' && process.env.ANTHROPIC_API_KEY;
  const provider = useClaude ? 'anthropic' : 'groq';
  const raw = useClaude ? await analyzeWithClaude(prompt) : await analyzeWithGroq(prompt);
  const analysis = sanitizeAnalysis(extractJson(raw));
  if (!analysis) throw new Error(`Analyse LLM (${provider}) : JSON invalide — "${(raw || '').slice(0, 200)}"`);
  return { analysis, provider };
}

/**
 * Met à jour le prospect après analyse. Il n'existe pas encore de fonction
 * d'écriture CRM côté snapss (sync.js est lecture seule, l'écriture SNAPSS est
 * la partie d'Arthur) — on écrit donc dans la table locale `prospects`.
 * NB : `statut` sera réécrasé par la prochaine synchro SNAPSS ; les colonnes
 * dernier_appel_* et date_rappel, elles, survivent (hors payload de sync.js).
 */
async function updateProspectAfterCall(leadId, analysis) {
  if (!leadId || !supabase) return;
  const patch = {
    dernier_appel_at: new Date().toISOString(),
    dernier_appel_statut: analysis.statut,
    date_rappel: analysis.date_rappel_suggeree,
  };
  const pipeline = analysis.statut ? STATUT_TO_PIPELINE[analysis.statut] : null;
  if (pipeline) patch.statut = pipeline;

  const { error } = await supabase.from('prospects').update(patch).eq('id', leadId);
  if (error) console.error('[DIALER] update prospect KO :', error.message);
}

/**
 * Pipeline complet post-appel. Déclenché par le webhook quand l'enregistrement
 * est prêt. Idempotent (guard mémoire + statut en base : Twilio retry ses webhooks).
 */
async function processCallRecording(callSid, recordingUrl) {
  if (!supabase) { console.error('[DIALER] Supabase non configuré'); return; }
  if (_inFlight.has(callSid)) return;
  _inFlight.add(callSid);

  try {
    const { data: call, error } = await supabase
      .from('calls').select('id, lead_id, processing_status, transcript').eq('call_sid', callSid).single();
    if (error || !call) { console.error(`[DIALER] call ${callSid} introuvable en base`); return; }
    if (call.processing_status === 'traite' && call.transcript) return; // déjà traité (retry webhook)

    const t0 = Date.now();
    const buffer = await downloadRecording(recordingUrl);
    const transcript = await transcribeCallRecording(buffer);
    if (!transcript || transcript.length < 10) throw new Error('Transcription vide — appel trop court ou silence.');

    const { analysis, provider } = await analyzeTranscript(transcript);

    const { error: upErr } = await supabase.from('calls').update({
      recording_url: recordingUrl,
      transcript,
      statut: analysis.statut,
      objections: analysis.objections,
      resume: analysis.resume,
      prochaine_action: analysis.prochaine_action,
      date_rappel_suggeree: analysis.date_rappel_suggeree,
      processing_status: 'traite',
      llm_provider: provider,
      error: null,
      updated_at: new Date().toISOString(),
    }).eq('call_sid', callSid);
    if (upErr) throw new Error('Supabase update calls : ' + upErr.message);

    await updateProspectAfterCall(call.lead_id, analysis);
    console.log(`[DIALER] ✓ ${callSid} traité en ${((Date.now() - t0) / 1000).toFixed(1)}s — statut ${analysis.statut} (${provider})`);
  } catch (err) {
    console.error(`[DIALER] ✗ pipeline ${callSid} :`, err.message);
    await supabase.from('calls')
      .update({ processing_status: 'erreur', error: err.message.slice(0, 500), updated_at: new Date().toISOString() })
      .eq('call_sid', callSid)
      .then(({ error: e }) => { if (e) console.error('[DIALER] update erreur KO :', e.message); });
  } finally {
    _inFlight.delete(callSid);
  }
}

/**
 * Statut final d'appel sans enregistrement exploitable (no-answer, busy, failed…)
 * → marque l'appel injoignable + trace sur le prospect (sans toucher son statut
 * pipeline : la sémantique NRP_1/NRP_2 reste gérée côté CRM).
 */
async function handleFinalCallStatus(callSid, params) {
  if (!supabase) return;
  const duration = parseInt(params.CallDuration, 10);
  const patch = { updated_at: new Date().toISOString() };
  if (!Number.isNaN(duration)) patch.duration_seconds = duration;
  if (params.AnsweredBy) patch.answered_by = params.AnsweredBy;

  const noContact = ['busy', 'no-answer', 'failed', 'canceled'].includes(params.CallStatus);
  if (noContact) {
    patch.statut = 'injoignable';
    patch.processing_status = 'traite';
    patch.resume = 'Appel non abouti (' + params.CallStatus + ').';
  } else if (params.CallStatus === 'completed') {
    patch.processing_status = 'complete'; // l'enregistrement suivra via recordingStatusCallback
  }

  const { data, error } = await supabase.from('calls').update(patch).eq('call_sid', callSid).select('lead_id').single();
  if (error) { console.error('[DIALER] update statut final KO :', error.message); return; }

  if (noContact && data?.lead_id) {
    await supabase.from('prospects').update({
      dernier_appel_at: new Date().toISOString(),
      dernier_appel_statut: 'injoignable',
    }).eq('id', data.lead_id);
  }
}

module.exports = {
  processCallRecording,
  handleFinalCallStatus,
  analyzeTranscript,
  transcribeCallRecording,
  downloadRecording,
  extractJson,
  sanitizeAnalysis,
};
