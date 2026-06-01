/**
 * calls/transcribe.js — Appel Deepgram Nova-2 FR avec diarisation
 */

const apiTracker = require('../../shared/api-tracker');

const DEEPGRAM_URL = 'https://api.deepgram.com/v1/listen';

/**
 * Transcrit un buffer audio via Deepgram Nova-2 FR avec diarisation.
 * @param {Buffer} audioBuffer - Buffer audio brut
 * @param {string} mimeType - Type MIME (default: audio/ogg)
 * @returns {Object} { transcript_raw, transcript_diarized, utterances, audio_duration_sec, diarisation_fiable }
 */
async function transcribeAudio(audioBuffer, mimeType) {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw Object.assign(new Error('DEEPGRAM_API_KEY manquant'), { error_step: 'transcription' });

  if (audioBuffer.length > 25 * 1024 * 1024) {
    throw Object.assign(new Error('Audio trop volumineux (>25MB)'), { error_step: 'transcription' });
  }

  const url = new URL(DEEPGRAM_URL);
  url.searchParams.set('model', 'nova-2');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('diarize', 'true');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('utterances', 'true');

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Token ${apiKey}`,
          'Content-Type': mimeType || 'audio/ogg',
        },
        body: audioBuffer,
        signal: AbortSignal.timeout(120000),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Deepgram HTTP ${res.status}: ${body}`);
      }

      apiTracker.track('deepgram', {});
      const data = await res.json();

      const channel = data?.results?.channels?.[0];
      const alt = channel?.alternatives?.[0];
      const transcript_raw = (alt?.transcript || '').trim();
      const words = alt?.words || [];
      const utterances = data?.results?.utterances || [];
      const duration = data?.metadata?.duration || 0;

      // Build diarized transcript
      const transcript_diarized = utterances.map(u => ({
        speaker: u.speaker,
        text: u.transcript,
        start: u.start,
        end: u.end,
      }));

      // Diarisation fiable = au moins 2 speakers distincts
      const speakers = new Set(utterances.map(u => u.speaker));
      const diarisation_fiable = speakers.size >= 2;

      console.log(`[calls/transcribe] Deepgram OK — ${duration.toFixed(1)}s, ${speakers.size} speakers, ${words.length} words`);

      return {
        transcript_raw,
        transcript_diarized,
        utterances,
        words,
        audio_duration_sec: duration,
        diarisation_fiable,
      };
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        console.warn(`[calls/transcribe] Deepgram attempt 1 failed: ${err.message}, retrying...`);
      }
    }
  }

  throw Object.assign(lastErr || new Error('Transcription failed'), { error_step: 'transcription' });
}

module.exports = { transcribeAudio };
