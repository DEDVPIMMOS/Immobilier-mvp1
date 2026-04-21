/**
 * transcription-local.js — Transcription functions pour le pipeline
 * Extrait de pipeline.js pour rester sous 400 lignes
 */

const fs = require('fs');
const path = require('path');
const { groqFetch } = require('../../shared/helpers');

const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY || '';
const ASSEMBLYAI_API_KEY = process.env.ASSEMBLYAI_API_KEY || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const ASSEMBLYAI_ORIGINAL_EXT = new Set(['.m4a', '.mp3', '.mp4', '.wav', '.aac', '.flac', '.ogg', '.opus', '.webm', '.mov', '.m4b']);

async function transcribeWithDeepgram(audioPath) {
  const apiKey = DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error('DEEPGRAM_API_KEY manquant.');
  const buffer = fs.readFileSync(audioPath);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');
  const ext = path.extname(audioPath).toLowerCase();
  const mimeTypes = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.webm': 'audio/webm' };
  const contentType = mimeTypes[ext] || 'audio/wav';
  const url = new URL('https://api.deepgram.com/v1/listen');
  url.searchParams.set('language', 'fr');
  url.searchParams.set('punctuate', 'true');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('model', 'nova-2');
  const res = await fetch(url.toString(), { method: 'POST', headers: { Authorization: `Token ${apiKey}`, 'Content-Type': contentType }, body: buffer, signal: AbortSignal.timeout(600000) });
  if (!res.ok) throw new Error('Deepgram: ' + (await res.text()));
  const data = await res.json();
  const transcript = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';
  if (transcript.length < 20) console.warn('[Deepgram] Transcription très courte (' + transcript.length + ' car.).');
  return transcript.trim();
}

async function transcribeWithAssemblyAI(wavPath, originalPathForTranscription = null) {
  const apiKey = ASSEMBLYAI_API_KEY;
  if (!apiKey) throw new Error('ASSEMBLYAI_API_KEY manquant.');
  let pathToUpload = wavPath;
  if (originalPathForTranscription && fs.existsSync(originalPathForTranscription)) {
    const ext = path.extname(originalPathForTranscription).toLowerCase();
    if (ASSEMBLYAI_ORIGINAL_EXT.has(ext)) pathToUpload = originalPathForTranscription;
  }
  const buffer = fs.readFileSync(pathToUpload);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');
  const uploadRes = await fetch('https://api.assemblyai.com/v2/upload', { method: 'POST', headers: { Authorization: apiKey, 'Content-Type': 'application/octet-stream' }, body: buffer });
  if (!uploadRes.ok) { const t = await uploadRes.text(); throw new Error('AssemblyAI upload: ' + (t || uploadRes.status)); }
  const { upload_url } = await uploadRes.json();
  const transcriptPayload = { audio_url: upload_url, language_code: 'fr', punctuate: true, format_text: true, speech_models: ['universal-2'], language_detection: false };
  const transcriptRes = await fetch('https://api.assemblyai.com/v2/transcript', { method: 'POST', headers: { Authorization: apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(transcriptPayload) });
  if (!transcriptRes.ok) { const t = await transcriptRes.text(); throw new Error('AssemblyAI transcript: ' + (t || transcriptRes.status)); }
  const { id } = await transcriptRes.json();
  const POLL_INTERVAL_MS = 5000;
  const MAX_POLL_ATTEMPTS = 600;
  for (let i = 0; i < MAX_POLL_ATTEMPTS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const statusRes = await fetch(`https://api.assemblyai.com/v2/transcript/${id}`, { headers: { Authorization: apiKey } });
    const data = await statusRes.json();
    if (data.status === 'completed') {
      const text = data.text || '';
      if (text.length < 20) console.warn('[AssemblyAI] Transcription très courte (' + text.length + ' car.).');
      return text;
    }
    if (data.status === 'error') throw new Error(data.error || 'AssemblyAI erreur');
    if (i > 0 && i % 24 === 0) console.log(`[AssemblyAI] Transcription en cours… (${Math.round((i * POLL_INTERVAL_MS) / 60000)} min)`);
  }
  throw new Error('AssemblyAI timeout (attente > 50 min). Réessayez ou utilisez un fichier plus court.');
}

const GROQ_WHISPER_MIME = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.webm': 'audio/webm' };

async function transcribeWithGroqWhisper(audioPath) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY requis pour la transcription.');
  const buffer = fs.readFileSync(audioPath);
  if (buffer.length === 0) throw new Error('Fichier audio vide.');
  const ext = path.extname(audioPath).toLowerCase();
  const contentType = GROQ_WHISPER_MIME[ext] || 'audio/wav';
  const filename = ext ? `audio${ext}` : 'audio.wav';
  const FormData = require('form-data');
  const form = new FormData();
  form.append('file', buffer, { filename, contentType });
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'fr');
  form.append('response_format', 'text');
  const formBuffer = form.getBuffer();
  const headers = form.getHeaders();
  headers.Authorization = `Bearer ${GROQ_API_KEY}`;
  headers['Content-Length'] = formBuffer.length;
  const res = await groqFetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers, body: formBuffer });
  if (!res.ok) throw new Error('Groq Whisper: ' + (await res.text()));
  return (await res.text()).trim();
}

module.exports = {
  transcribeWithDeepgram,
  transcribeWithAssemblyAI,
  transcribeWithGroqWhisper,
  ASSEMBLYAI_ORIGINAL_EXT,
};
