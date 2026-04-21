/**
 * services/transcription.js
 * Services de transcription audio (Deepgram, AssemblyAI, Groq Whisper)
 * Extraction depuis server.js pour modularité
 */

const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');

const ASSEMBLYAI_ORIGINAL_EXT = new Set(['.mp3', '.m4a', '.mp4', '.wav', '.flac']);

/**
 * Extraction audio duration via ffprobe
 * @param {string} audioPath - Chemin vers le fichier audio
 * @returns {Promise<number|null>} - Durée en secondes ou null
 */
function getAudioDuration(audioPath) {
  return new Promise((resolve) => {
    ffmpeg(audioPath).ffprobe((err, metadata) => {
      if (err) {
        console.log('⚠️ ffprobe error:', err.message);
        resolve(null);
        return;
      }
      const duration = metadata?.format?.duration;
      if (duration != null && !isNaN(duration)) {
        console.log('⏱️ Duration detected:', Math.round(duration), 'sec');
        resolve(parseFloat(duration));
      } else {
        console.log('⚠️ No duration in metadata');
        resolve(null);
      }
    });
  });
}

/**
 * Transcription via Deepgram (Nova-2, français, ponctuation automatique)
 * @param {string} audioPath - Chemin vers fichier audio
 * @returns {Promise<string>} - Texte transcrit
 */
async function transcribeWithDeepgram(audioPath) {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error('DEEPGRAM_API_KEY manquant.');

  const buffer = fs.readFileSync(audioPath);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');

  const ext = path.extname(audioPath).toLowerCase();
  const mimeTypes = {
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
  };
  const contentType = mimeTypes[ext] || 'audio/wav';

  const url = new URL('https://api.deepgram.com/v1/listen');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('model', 'nova-2');

  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Token ${apiKey}`,
      'Content-Type': contentType,
    },
    body: buffer,
    signal: AbortSignal.timeout(600000), // 10 min max pour 45 min audio
  });

  if (!res.ok) throw new Error('Deepgram: ' + (await res.text()));

  const data = await res.json();
  const transcript = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
  if (transcript.length < 20) {
    console.warn('[Deepgram] Transcription très courte (' + transcript.length + ' car.).');
  }

  // Track Deepgram usage
  try {
    const duration = data?.metadata?.duration || 0;
    require('./api-tracker').track('deepgram', { seconds: duration });
  } catch (_) {}

  return transcript.trim();
}

/**
 * Transcription de secours via AssemblyAI (plus précis, mais plus lent)
 * Upload → polling 5s → résultat quand status='completed'
 * @param {string} wavPath - Chemin WAV converti
 * @param {string|null} originalPathForTranscription - Chemin original si meilleure qualité
 * @returns {Promise<string>} - Texte transcrit
 */
async function transcribeWithAssemblyAI(wavPath, originalPathForTranscription = null) {
  const apiKey = process.env.ASSEMBLYAI_API_KEY;
  if (!apiKey) throw new Error('ASSEMBLYAI_API_KEY manquant.');

  let pathToUpload = wavPath;
  if (originalPathForTranscription && fs.existsSync(originalPathForTranscription)) {
    const ext = path.extname(originalPathForTranscription).toLowerCase();
    if (ASSEMBLYAI_ORIGINAL_EXT.has(ext)) {
      pathToUpload = originalPathForTranscription;
    }
  }

  const buffer = fs.readFileSync(pathToUpload);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');

  // Upload
  const uploadRes = await fetch('https://api.assemblyai.com/v2/upload', {
    method: 'POST',
    headers: { Authorization: apiKey, 'Content-Type': 'application/octet-stream' },
    body: buffer,
  });

  if (!uploadRes.ok) {
    const t = await uploadRes.text();
    throw new Error('AssemblyAI upload: ' + (t || uploadRes.status));
  }

  const { upload_url } = await uploadRes.json();

  // Submit transcription
  const transcriptPayload = {
    audio_url: upload_url,
    language_code: 'fr',
    punctuate: true,
    format_text: true,
    speech_models: ['universal-2'],
    language_detection: false,
  };

  const transcriptRes = await fetch('https://api.assemblyai.com/v2/transcript', {
    method: 'POST',
    headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(transcriptPayload),
  });

  if (!transcriptRes.ok) {
    const t = await transcriptRes.text();
    throw new Error('AssemblyAI transcript: ' + (t || transcriptRes.status));
  }

  const { id } = await transcriptRes.json();

  // Polling jusqu'à 50 min max
  const POLL_INTERVAL_MS = 5000;
  const MAX_POLL_ATTEMPTS = 600; // 600 * 5s = 50 min
  const MAX_CONSECUTIVE_FAILS = 5; // tolère ~25s de panne réseau avant d'abandonner
  let consecutiveFails = 0;

  for (let i = 0; i < MAX_POLL_ATTEMPTS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

    let data;
    try {
      const statusRes = await fetch(`https://api.assemblyai.com/v2/transcript/${id}`, {
        headers: { Authorization: apiKey },
        signal: AbortSignal.timeout(15000),
      });
      if (!statusRes.ok) {
        throw new Error('HTTP ' + statusRes.status);
      }
      data = await statusRes.json();
      consecutiveFails = 0;
    } catch (err) {
      consecutiveFails++;
      console.warn(`[AssemblyAI] poll #${i} échec (${err.message}) — ${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}`);
      if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
        throw new Error(`AssemblyAI polling: ${MAX_CONSECUTIVE_FAILS} échecs consécutifs (${err.message})`);
      }
      continue;
    }

    if (data.status === 'completed') {
      const text = data.text || '';
      if (text.length < 20) {
        console.warn('[AssemblyAI] Transcription très courte (' + text.length + ' car.)');
      }
      return text;
    }

    if (data.status === 'error') {
      throw new Error(data.error || 'AssemblyAI erreur');
    }
  }

  throw new Error('AssemblyAI timeout (> 50 min)');
}

/**
 * Transcription rapide via Groq Whisper (pour dictées courtes < 25 MB)
 * @param {string} audioPath - Chemin vers fichier audio
 * @returns {Promise<string>} - Texte transcrit
 */
async function transcribeWithGroqWhisper(audioPath) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY manquant.');

  const buffer = fs.readFileSync(audioPath);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');

  const ext = path.extname(audioPath).toLowerCase();
  const mimeTypes = {
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.flac': 'audio/flac',
  };
  const contentType = mimeTypes[ext] || 'audio/wav';

  const FormData = require('form-data');
  const form = new FormData();
  form.append('file', buffer, { filename: path.basename(audioPath), contentType });
  form.append('model', 'whisper-large-v3');
  form.append('language', 'fr');
  form.append('response_format', 'json');

  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...form.getHeaders(),
    },
    body: form,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error('Groq Whisper: ' + text);
  }

  const data = await res.json();
  return (data.text || '').trim();
}

module.exports = {
  getAudioDuration,
  transcribeWithDeepgram,
  transcribeWithAssemblyAI,
  transcribeWithGroqWhisper,
};
