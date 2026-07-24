/**
 * calls/pipeline.js — Orchestrateur principal analyse d'appels B2B
 */

const { supabase } = require('../../shared/supabase');
const { transcribeAudio } = require('./transcribe');
const { analyzeTranscript } = require('./analyze');
const { computeMetrics } = require('./metrics');
const { formatFeedback } = require('./feedback');
const errorLog = require('../../shared/error-logger');

/**
 * Met a jour le status d'un call en DB
 */
async function updateStatus(callId, status) {
  const { error } = await supabase
    .from('calls')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', callId);
  if (error) console.warn(`[calls/pipeline] updateStatus ${status} failed:`, error.message);
}

/**
 * Finalise un call avec les donnees fournies
 */
async function finishCall(callId, data) {
  const { error } = await supabase
    .from('calls')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', callId);
  if (error) console.error(`[calls/pipeline] finishCall failed:`, error.message);
}

/**
 * Pipeline complet : audio -> transcription -> analyse -> feedback
 * @param {Buffer} audioBuffer - Buffer audio brut
 * @param {string} waMessageId - WhatsApp message_id pour dedup
 * @param {string} [mimeType] - Type MIME audio
 * @param {Object} [pretranscribed] - resultat transcribeAudio deja obtenu (agent vocal hors
 *   sprint : le vocal est transcrit AVANT le routage — on ne paie/attend pas Deepgram 2 fois).
 * @returns {string} Feedback WhatsApp formate
 */
async function processCall(audioBuffer, waMessageId, mimeType, pretranscribed) {
  if (!supabase) throw new Error('Supabase non configure');

  // 1. Creer le job en DB
  const { data: callData, error: insertErr } = await supabase
    .from('calls')
    .insert({
      status: 'PENDING',
      whatsapp_message_id: waMessageId,
    })
    .select()
    .maybeSingle();

  if (insertErr || !callData) {
    const err = new Error(`Insert call failed: ${insertErr?.message || 'no data'}`);
    errorLog.log('calls-pipeline', err);
    throw err;
  }

  const callId = callData.id;
  console.log(`[calls/pipeline] Call ${callId} created — PENDING`);

  try {
    // 2. Transcription Deepgram (sautee si deja faite en amont — memes champs, meme source)
    await updateStatus(callId, 'TRANSCRIBING');
    const transcription = pretranscribed || await transcribeAudio(audioBuffer, mimeType);

    // 3. Verification transcription non vide (echec reel Deepgram, pas une histoire de duree).
    //    Un vocal court mais informatif ("annule, reporte jeudi") doit passer a l'analyse.
    //    Piege JS : "".split(/\s+/).length === 1 → on trim AVANT de compter, sinon un vrai
    //    transcript vide compterait 1 mot et ne serait jamais detecte.
    const trimmed = (transcription.transcript_raw || '').trim();
    const wordCount = trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
    if (wordCount === 0) {
      const emptyMsg = '\uD83C\uDF99\uFE0F Vocal non transcrit, redicte.';
      await finishCall(callId, {
        status: 'DONE',
        transcript_raw: transcription.transcript_raw,
        audio_duration_sec: transcription.audio_duration_sec,
        diarisation_fiable: transcription.diarisation_fiable,
        feedback_whatsapp: emptyMsg,
      });
      console.log(`[calls/pipeline] Call ${callId} — transcript vide (echec transcription)`);
      return { callId, analysis: null, feedback: emptyMsg, emptyTranscript: true, duration: transcription.audio_duration_sec };
    }

    // 4. Analyse Groq
    await updateStatus(callId, 'ANALYZING');
    const analysis = await analyzeTranscript(transcription.utterances);

    // 5. Metriques deterministes
    const metrics = computeMetrics(
      transcription.utterances,
      transcription.words,
      analysis?.commercial_speaker_label,
      transcription.diarisation_fiable
    );

    // 6. Formater feedback
    const feedback = formatFeedback({
      analysis,
      metrics,
      duration: transcription.audio_duration_sec,
      diarisation_fiable: transcription.diarisation_fiable,
    });

    // 7. Persister
    await finishCall(callId, {
      status: 'DONE',
      transcript_raw: transcription.transcript_raw,
      transcript_diarized: transcription.transcript_diarized,
      utterances: transcription.utterances,
      commercial_speaker_label: analysis?.commercial_speaker_label,
      diarisation_fiable: transcription.diarisation_fiable,
      audio_duration_sec: transcription.audio_duration_sec,
      analysis: analysis,
      metrics: metrics,
      analyse_partielle: analysis === null,
      feedback_whatsapp: feedback,
    });

    console.log(`[calls/pipeline] Call ${callId} — DONE`);
    return { callId, analysis, feedback, tooShort: false, duration: transcription.audio_duration_sec };

  } catch (err) {
    console.error(`[calls/pipeline] Call ${callId} FAILED:`, err.message);
    await finishCall(callId, {
      status: 'FAILED',
      error_step: err.error_step || 'unknown',
      error_message: err.message,
    });
    throw err;
  }
}

module.exports = { processCall };
