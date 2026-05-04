/**
 * routes/upload.js
 * Routes Upload audio + Jobs (GET/validate/regenerate/send/save-edited)
 * + Legacy GET /api/acquereurs + POST /api/analyze-chunk
 * Extraites depuis server.js — étape 6/6
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const { supabase } = require('../../shared/supabase');
const { sanitizeForPrompt, groqFetch, extractFirstJSON } = require('../../shared/helpers');
const { callGroq: callGroq70b, extractContent: groqText } = require('../../shared/groq-client');
const {
  jobsInMemory, AUDIO_BUCKET, MAX_REGENERATIONS, GROQ_API_KEY,
  updateJob, setJobFailed, convertToWav,
  analyzeDictation, generateStructuredReports,
  transcribeWithGroqWhisper, upsertAcquereurFromJob, linkBienToJob, ensureInitialAction,
} = require('./pipeline');
const { requireAuth, mustHaveAgent } = require('../../middleware/auth');

// Multer : stocker dans le dossier audio
const upload = multer({ dest: AUDIO_BUCKET, limits: { fileSize: 500 * 1024 * 1024 } });

// ─── Rate limiter upload (in-memory) ─────────────────────────────
const _uploadRateMap = new Map();
const UPLOAD_RATE_MAX = 10;
const UPLOAD_RATE_WINDOW = 10 * 60 * 1000;

function checkUploadRateLimit(ip) {
  const now = Date.now();
  const entry = _uploadRateMap.get(ip);
  if (!entry || now - entry.start > UPLOAD_RATE_WINDOW) { _uploadRateMap.set(ip, { start: now, count: 1 }); return true; }
  entry.count++;
  if (entry.count > UPLOAD_RATE_MAX) return false;
  return true;
}
setInterval(() => { const now = Date.now(); for (const [ip, entry] of _uploadRateMap) { if (now - entry.start > UPLOAD_RATE_WINDOW) _uploadRateMap.delete(ip); } }, 5 * 60 * 1000);

// GET /api/acquereurs — liste dossiers AB pour dashboard (legacy)
router.get('/api/acquereurs', requireAuth, mustHaveAgent, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    let q = supabase.from('v_dossiers_ab').select('*').order('intention_score', { ascending: false }).limit(100);
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    let { data, error } = await q;
    if (error && /relation.*does not exist|42P01/i.test(error.message || '')) {
      q = supabase.from('dossiers_ab').select('*').order('derniere_visite_at', { ascending: false }).limit(100);
      if (req.agentId) q = q.eq('agent_id', req.agentId);
      const fallback = await q;
      data = fallback.data; error = fallback.error;
    }
    if (error) throw error;
    const rows = (data || []).map((r) => ({ ...r, dossier_id: r.dossier_id ?? r.id }));
    return res.json(rows);
  } catch (e) { console.error('api/acquereurs:', e); return res.status(500).json({ error: e.message || 'Erreur.' }); }
});

// POST /api/upload
router.post('/api/upload', requireAuth, mustHaveAgent, upload.single('audio'), async (req, res) => {
  const clientIp = req.ip || req.connection.remoteAddress || 'unknown';
  if (!checkUploadRateLimit(clientIp)) return res.status(429).json({ error: 'Trop de requêtes, attendez quelques minutes.' });
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier audio fourni.' });

  const jobId = uuidv4();
  const ext = path.extname(req.file.originalname) || '.m4a';
  const originalName = `${jobId}_original${ext}`;
  const originalPath = path.join(AUDIO_BUCKET, originalName);
  const wavName = `${jobId}.wav`;
  const wavPath = path.join(AUDIO_BUCKET, wavName);

  try { fs.renameSync(req.file.path, originalPath); }
  catch (e) { try { fs.unlinkSync(req.file.path); } catch (_) {} return res.status(500).json({ error: 'Erreur lors de l\'enregistrement du fichier.' }); }

  let originalFileUrl = `/files/audio/${originalName}`;
  const inputMeta = {};
  if (req.body.nom_proprietaire) inputMeta.nom_proprietaire = String(req.body.nom_proprietaire).trim();
  if (req.body.adresse) inputMeta.adresse = String(req.body.adresse).trim();
  if (req.body.nom_acquereur) inputMeta.nom_acquereur = String(req.body.nom_acquereur).trim();
  if (req.body.type) inputMeta.type = String(req.body.type).trim();
  if (req.body.email_proprietaire) inputMeta.email_proprietaire = String(req.body.email_proprietaire).trim();
  if (req.body.acquereur_contact) { const v = String(req.body.acquereur_contact).trim(); inputMeta.acquereur_contact = v; inputMeta.acquereur_email = v; }
  if (req.body.configuration_visite) inputMeta.configuration_visite = String(req.body.configuration_visite).trim();
  if (req.body.situation_familiale) inputMeta.situation_familiale = String(req.body.situation_familiale).trim();
  if (!inputMeta.situation_familiale && req.body.situationFamiliale) inputMeta.situation_familiale = String(req.body.situationFamiliale).trim();
  if (req.body.profil_profession) inputMeta.profil_profession = String(req.body.profil_profession).trim();
  if (req.body.profil_organisation_familiale) inputMeta.profil_organisation_familiale = String(req.body.profil_organisation_familiale).trim();
  if (req.body.style_agent) inputMeta.style_agent = String(req.body.style_agent).trim();
  if (req.body.agent_signature) inputMeta.agent_signature = String(req.body.agent_signature).trim();
  if (req.body.ressenti_agent) inputMeta.ressenti_agent = String(req.body.ressenti_agent).trim();
  if (!inputMeta.agent_signature && req.body.signatureAgent) inputMeta.agent_signature = String(req.body.signatureAgent).trim();
  if (req.body.mode) inputMeta.mode = String(req.body.mode).trim();
  if (req.body.is_contre_visite) inputMeta.is_contre_visite = String(req.body.is_contre_visite).trim();
  if (req.body.acquereur_id_existant) { const v = String(req.body.acquereur_id_existant).trim(); if (/^[0-9a-f-]{36}$/i.test(v)) inputMeta.acquereur_id_existant = v; }

  if (!supabase) {
    jobsInMemory.set(jobId, { id: jobId, status: 'UPLOADED', audio_url: originalFileUrl, input_meta_json: inputMeta, created_at: new Date().toISOString(), version_history: [], send_log: {} });
    setImmediate(() => { try { convertToWav(originalPath, wavPath, jobId, originalPath); } catch (err) { setJobFailed(jobId, 'Conversion crash: ' + (err.message || '')); } });
    return res.status(201).json({ job_id: jobId });
  }

  try {
    const buffer = fs.readFileSync(originalPath);
    const contentType = ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mpeg' : 'audio/mp4';
    const { error: upErr } = await supabase.storage.from('audio').upload(originalName, buffer, { contentType, upsert: true });
    if (!upErr) { const { data: urlData } = supabase.storage.from('audio').getPublicUrl(originalName); originalFileUrl = urlData.publicUrl; }
  } catch (e) { console.error('Supabase storage upload error:', e); }

  const jobInsert = { id: jobId, status: 'UPLOADED', audio_url: originalFileUrl, input_meta_json: inputMeta };
  if (req.agentId) jobInsert.agent_id = req.agentId;
  const { error } = await supabase.from('jobs').insert(jobInsert);
  if (error) { try { fs.unlinkSync(originalPath); } catch (_) {} console.error('[upload] DB insert error:', error.message); return res.status(500).json({ error: 'Erreur base de données.' }); }

  setImmediate(() => { try { convertToWav(originalPath, wavPath, jobId, originalPath); } catch (err) { setJobFailed(jobId, 'Conversion crash: ' + (err.message || '')); } });
  res.status(201).json({ job_id: jobId });
});

// POST /api/refine-cr
router.post('/api/refine-cr', requireAuth, mustHaveAgent, async (req, res) => {
  const { type, tone } = req.body || {};
  let content = typeof (req.body || {}).content === 'string' ? req.body.content.trim() : '';
  if (!content) return res.status(400).json({ error: 'content requis' });
  if (content.length > 50000) return res.status(400).json({ error: 'content trop long (max 50000).' });
  if (!GROQ_API_KEY) return res.status(503).json({ error: 'GROQ_API_KEY requis' });
  const toneInstructions = { chaleureux: 'Rends le texte plus chaleureux et humain.', formel: 'Rends le texte plus formel et professionnel.', concis: 'Raccourcis le texte de moitié.', detaille: 'Développe et enrichis le texte.', direct: 'Va droit au but.', rassurant: 'Adopte un ton rassurant et positif.', urgent: 'Donne un sentiment d\'urgence subtil.' };
  const toneInstruction = toneInstructions[tone] || 'Améliore la formulation générale.';
  const basePrompt = type === 'vendeur' ? `Tu es un agent immobilier expert. Réécris ce message destiné au propriétaire vendeur. ${toneInstruction} 5-8 lignes max. Retourne UNIQUEMENT le texte réécrit.` : `Tu es un agent immobilier expert. Réécris ce compte-rendu interne. ${toneInstruction} Retourne UNIQUEMENT le texte réécrit.`;
  try {
    const data = await callGroq70b([{ role: 'system', content: basePrompt }, { role: 'user', content }], { max_tokens: 800, temperature: 0.4, module: 'refine-cr' });
    return res.json({ refined: groqText(data) });
  } catch (err) { console.error('refine-cr error:', err.message); return res.status(500).json({ error: 'Erreur interne.' }); }
});

// POST /api/upload-dictation
router.post('/api/upload-dictation', requireAuth, mustHaveAgent, upload.single('audio'), async (req, res) => {
  const clientIp = req.ip || req.connection.remoteAddress || 'unknown';
  if (!checkUploadRateLimit(clientIp)) return res.status(429).json({ error: 'Trop de requêtes.' });
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier audio fourni.' });
  const ext = path.extname(req.file.originalname || '') || '.m4a';
  const tempPath = path.join(AUDIO_BUCKET, `dictation_${Date.now()}${ext}`);
  try { fs.renameSync(req.file.path, tempPath); } catch (_) { fs.copyFileSync(req.file.path, tempPath); try { fs.unlinkSync(req.file.path); } catch (_) {} }
  try {
    if (!GROQ_API_KEY) return res.status(503).json({ error: 'GROQ_API_KEY requis.' });
    const transcript = await transcribeWithGroqWhisper(tempPath);
    try { fs.unlinkSync(tempPath); } catch (_) {}

    const meta = { nom_proprietaire: req.body.nom_proprietaire || '', adresse: req.body.adresse || '', nom_acquereur: req.body.nom_acquereur || '', acquereur_contact: req.body.acquereur_contact || '', situation_familiale: req.body.situation_familiale || '', email_proprietaire: req.body.email_proprietaire || '', agent_signature: req.body.agent_signature || '', style_agent: req.body.style_agent || 'professionnel', configuration_visite: req.body.configuration_visite || 'agent_client', ressenti_agent: req.body.ressenti_agent || null };
    const analysisPromise = analyzeDictation(transcript);
    const transcriptClean = transcript.replace(/\s+/g, ' ').trim();
    const metaParts = [];
    if (meta.nom_proprietaire) metaParts.push(`Propriétaire : ${meta.nom_proprietaire}`);
    if (meta.adresse) metaParts.push(`Adresse : ${meta.adresse}`);
    if (meta.nom_acquereur) metaParts.push(`Acquéreur : ${meta.nom_acquereur}`);
    const metaLine = metaParts.join(' | ');

    let cr_vendeur = '', cr_manager = '', crPartial = false;
    try {
      const reports = await generateStructuredReports(transcriptClean, metaLine, meta);
      cr_vendeur = reports.compte_rendu_vendeur || reports.cr_vendeur || '';
      cr_manager = reports.compte_rendu_interne || reports.cr_manager || '';
    } catch (crErr) {
      console.error('CR generation failed, trying fallback:', crErr.message);
      try {
        const contextSimple = (meta.nom_proprietaire ? `Propriétaire : ${sanitizeForPrompt(meta.nom_proprietaire, 200)}. ` : '') + (meta.adresse ? `Bien : ${sanitizeForPrompt(meta.adresse, 200)}. ` : '') + (meta.nom_acquereur ? `Acquéreur : ${sanitizeForPrompt(meta.nom_acquereur, 200)}. ` : '');
        const fallbackData = await callGroq70b([{ role: 'system', content: 'Tu es un agent immobilier expert.' }, { role: 'user', content: `${contextSimple}\n\nTranscription :\n<transcription>\n${sanitizeForPrompt(transcriptClean, 40000)}\n</transcription>\n\nGénère :\n1. MESSAGE PROPRIÉTAIRE (4-5 lignes)\n2. COMPTE-RENDU INTERNE\n\nFormat:\nMESSAGE PROPRIÉTAIRE:\n[message]\n\nCOMPTE-RENDU INTERNE:\n[CR]` }], { max_tokens: 1200, temperature: 0.4, module: 'upload-fallback' });
        if (fallbackData) {
          const raw = groqText(fallbackData);
          const matchV = raw.match(/MESSAGE PROPRI[ÉE]TAIRE\s*:\s*([\s\S]+?)(?=COMPTE-RENDU INTERNE|$)/i);
          const matchI = raw.match(/COMPTE-RENDU INTERNE\s*:\s*([\s\S]+)/i);
          cr_vendeur = matchV ? matchV[1].trim() : raw.split('\n\n')[0].trim();
          cr_manager = matchI ? matchI[1].trim() : raw;
        }
      } catch (fbErr) { cr_vendeur = transcript.substring(0, 2000); cr_manager = 'Compte-rendu non disponible (quota IA atteint)'; crPartial = true; }
    }

    let analysis = {};
    try { analysis = await analysisPromise; } catch (analysisErr) { analysis = {}; crPartial = true; }
    const checklist = { 'points-forts': !!(analysis.points_forts && String(analysis.points_forts).trim()), 'points-faibles': !!(analysis.points_faibles && String(analysis.points_faibles).trim()), verbatim: !!(analysis.verbatim && String(analysis.verbatim).trim()), budget: !!(analysis.budget && String(analysis.budget).trim()), timing: !!(analysis.timing && String(analysis.timing).trim()), concurrence: !!(analysis.concurrence && String(analysis.concurrence).trim()), next: !!(analysis.next_step && String(analysis.next_step).trim()) };

    const dictJobId = uuidv4();
    let persistError = null;
    if (supabase) {
      try {
        const hasSignaux = [analysis.budget, analysis.timing, analysis.verbatim].filter(Boolean).length;
        const ressentiIntervals = { coup_de_coeur: [8, 10], interesse: [5, 7], pas_convaincu: [2, 4], perdu: [0, 1] };
        const ressenti = meta.ressenti_agent;
        let intentionScore;
        if (ressenti && ressentiIntervals[ressenti]) {
          const [min, max] = ressentiIntervals[ressenti];
          const signalBonus = Math.min(hasSignaux, max - min);
          intentionScore = min + signalBonus;
        } else {
          intentionScore = hasSignaux >= 2 ? 7 : hasSignaux === 1 ? 5 : 4;
        }
        const nomAcq = meta.nom_acquereur || 'Inconnu';
        const dicteeBullets = [analysis.points_forts ? `Points forts : ${analysis.points_forts}` : null, analysis.points_faibles ? `Points faibles : ${analysis.points_faibles}` : null, analysis.verbatim ? `Verbatim clé : ${analysis.verbatim}` : null, analysis.budget ? `Budget : ${analysis.budget}` : null, analysis.timing ? `Timing : ${analysis.timing}` : null, analysis.concurrence ? `Concurrence : ${analysis.concurrence}` : null, analysis.next_step ? `Prochaine étape : ${analysis.next_step}` : null].filter(Boolean);
        const pfArray = Array.isArray(analysis.points_forts) ? analysis.points_forts : (analysis.points_forts ? String(analysis.points_forts).split(/\s*,\s*/).filter(Boolean) : []);
        const pfaArray = Array.isArray(analysis.points_faibles) ? analysis.points_faibles : (analysis.points_faibles ? String(analysis.points_faibles).split(/\s*,\s*/).filter(Boolean) : []);
        const actionArg = analysis.next_step || null;
        const structuredOutput = { mode: 'dictee', dictee_checkpoints: checklist, dictee_bullets: dicteeBullets, profil_social: { nom_acquereur: nomAcq, situation_actuelle: meta.situation_familiale || null }, contraintes: { dealbreakers: [], tolerances: { prix_ideal: null, prix_max_acceptable: null } }, analyse_decision: { intention_score: intentionScore, confidence_level: hasSignaux >= 2 ? 'solide' : 'fragile', priorites_acheteur: [] }, accroches_relance: { points_forts: pfArray, verbatim_decisif: analysis.verbatim || null }, points_forts_bien: pfArray, points_vigilance: pfaArray, signaux_achat: [], questions_a_creuser: [], action_immediate: actionArg ? { type: 'relance', delai: analysis.timing || null, argumentaire: actionArg } : {}, compte_rendu_vendeur: cr_vendeur, compte_rendu_interne: cr_manager };
        const jobInsert = { id: dictJobId, status: 'DONE', input_meta_json: { ...meta, nom_acquereur: nomAcq }, transcript_raw: transcript, transcript_clean: transcript, output_vendor: cr_vendeur, output_internal: cr_manager, structured_output: structuredOutput };
        if (req.agentId) jobInsert.agent_id = req.agentId;
        const { error: insertErr } = await supabase.from('jobs').insert(jobInsert);
        if (insertErr) { persistError = insertErr.message; }
        else {
          console.log('[dictation] job sauvegardé:', dictJobId);
          try {
            const bienIdFormulaire = (req.body.bien_id && req.body.bien_id !== '__nouveau__') ? req.body.bien_id : null;
            if (bienIdFormulaire) { await supabase.from('jobs').update({ bien_id: bienIdFormulaire }).eq('id', dictJobId); }
            else if (meta.adresse) { await linkBienToJob(dictJobId, meta); }
            await upsertAcquereurFromJob(dictJobId, structuredOutput, { ...meta, nom_acquereur: nomAcq });
            await ensureInitialAction(dictJobId).catch(e => console.error('[dictation] ensureInitialAction:', e.message));
          } catch (e) { persistError = e.message; }
        }
      } catch (dbErr) { persistError = dbErr.message; }
    }
    return res.json({ success: true, transcript, analysis, checklist, cr_vendeur, cr_manager, job_id: dictJobId, persist_error: persistError, partial: crPartial });
  } catch (err) { try { fs.unlinkSync(tempPath); } catch (_) {} console.error('upload-dictation error:', err); return res.status(500).json({ error: 'Erreur interne.' }); }
});

// POST /api/analyze
router.post('/api/analyze', requireAuth, mustHaveAgent, async (req, res) => {
  const { transcript, nom_acquereur, situation_familiale, agent_signature, adresse, style_agent, configuration_visite } = req.body;
  if (!transcript) return res.status(400).json({ error: 'transcript requis' });
  try {
    const meta = { nom_acquereur, situation_familiale, agent_signature, adresse, style_agent, configuration_visite };
    const metaParts = [];
    if (nom_acquereur) metaParts.push(`Acquéreur : ${nom_acquereur}`);
    if (adresse) metaParts.push(`Adresse : ${adresse}`);
    if (agent_signature) metaParts.push(`Agent : ${agent_signature}`);
    const reports = await generateStructuredReports(transcript, metaParts.join(' | '), meta);
    return res.json({ success: true, cr_vendeur: reports.compte_rendu_vendeur || '', cr_manager: reports.compte_rendu_interne || '', partial: false });
  } catch (err) { console.error('❌ [/api/analyze]', err.message); return res.status(500).json({ error: err.message }); }
});

// GET /api/job?job_id=xxx
router.get('/api/job', requireAuth, mustHaveAgent, async (req, res) => {
  const jobId = req.query.job_id;
  if (!jobId) return res.status(400).json({ error: 'job_id manquant.' });
  const statusMap = { UPLOADED: 'reçu', QUEUED: 'en cours', TRANSCRIBING: 'transcription', CLEANING: 'nettoyage', DIARIZING: 'transcription', WRITING: 'rédaction', DONE: 'prêt', FAILED: 'erreur' };

  function formatJob(row) {
    const so = row.structured_output || {};
    const vendorDisplay = (row.output_vendor_edited && String(row.output_vendor_edited).trim()) ? row.output_vendor_edited : (row.output_vendor || so.compte_rendu_vendeur || null);
    const internalDisplay = (row.output_internal_edited && String(row.output_internal_edited).trim()) ? row.output_internal_edited : (row.output_internal || so.compte_rendu_interne || null);
    return { id: row.id, status: statusMap[row.status] || row.status, original_file_url: row.audio_url, wav_file_url: so.wav_file_url || null, duration_sec: row.audio_duration_sec, error_message: row.error_message, created_at: row.created_at, transcript_raw: row.transcript_raw || null, transcript_clean: row.transcript_clean || null, output_vendor: row.output_vendor || so.compte_rendu_vendeur || null, output_internal: row.output_internal || so.compte_rendu_interne || null, output_vendor_edited: row.output_vendor_edited ?? null, output_internal_edited: row.output_internal_edited ?? null, agent_status: row.agent_status || 'GENERATED', version_history: row.version_history || [], send_log: row.send_log || {}, profil_social: row.profil_social || so.profil_social || null, structured_output: so, input_meta_json: row.input_meta_json || {}, vendor_display: vendorDisplay, internal_display: internalDisplay, acquereur_id: row.acquereur_id || null, bien_id: row.bien_id || null };
  }

  if (supabase) {
    const { data: row, error } = await supabase.from('jobs').select('*').eq('id', jobId).single();
    if (error || !row) return res.status(404).json({ error: 'Job introuvable.' });
    return res.json(formatJob(row));
  }
  const row = jobsInMemory.get(jobId);
  if (!row) return res.status(404).json({ error: 'Job introuvable.' });
  return res.json(formatJob(row));
});

// POST /api/job/:id/validate
router.post('/api/job/:id/validate', requireAuth, mustHaveAgent, async (req, res) => {
  const jobId = req.params.id;
  const version = (req.body && req.body.version) || 'original';
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { data: row, error: fetchErr } = await supabase.from('jobs').select('*').eq('id', jobId).single();
  if (fetchErr || !row) return res.status(404).json({ error: 'Job introuvable.' });
  if (row.status !== 'DONE') return res.status(400).json({ error: 'Job non terminé.' });
  const update = { agent_status: 'VALIDATED' };
  if (version === 'edited') { if (row.output_vendor_edited) update.output_vendor = row.output_vendor_edited; if (row.output_internal_edited) update.output_internal = row.output_internal_edited; }
  const history = Array.isArray(row.version_history) ? row.version_history : [];
  history.push({ at: new Date().toISOString(), action: 'validated', version });
  update.version_history = history;
  const { error: upErr } = await supabase.from('jobs').update(update).eq('id', jobId);
  if (upErr) return res.status(500).json({ error: upErr.message });
  return res.json({ ok: true, agent_status: 'VALIDATED' });
});

// POST /api/job/:id/regenerate
router.post('/api/job/:id/regenerate', requireAuth, mustHaveAgent, async (req, res) => {
  const jobId = req.params.id;
  const { target, current_vendor, current_internal } = req.body || {};
  let instructions = typeof (req.body || {}).instructions === 'string' ? req.body.instructions.trim() : '';
  if (!target || !instructions) return res.status(400).json({ error: 'target et instructions requis.' });
  if (instructions.length > 500) return res.status(400).json({ error: 'instructions trop longues (max 500).' });
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { data: row, error: fetchErr } = await supabase.from('jobs').select('*').eq('id', jobId).single();
  if (fetchErr || !row) return res.status(404).json({ error: 'Job introuvable.' });
  if (row.status !== 'DONE') return res.status(400).json({ error: 'Job non terminé.' });

  const history = Array.isArray(row.version_history) ? row.version_history : [];
  const regenCountForTarget = history.filter((e) => e.action === 'regenerate' && (e.target === target || target === 'both')).length;
  if (regenCountForTarget >= MAX_REGENERATIONS) return res.status(400).json({ error: `Limite de ${MAX_REGENERATIONS} reformulations atteinte.` });

  const vendorText = (typeof current_vendor === 'string' && current_vendor.trim()) ? current_vendor : (row.output_vendor_edited ?? row.output_vendor ?? '');
  const internalText = (typeof current_internal === 'string' && current_internal.trim()) ? current_internal : (row.output_internal_edited ?? row.output_internal ?? '');
  const REFORMAT_SYSTEM = 'Tu reformules le texte selon l\'instruction donnée. Garde la même structure et la même longueur approximative. Réponds UNIQUEMENT par le texte reformulé.';

  async function reformulate(text) {
    if (!text || !text.trim()) return text;
    const userContent = `Instruction : ${sanitizeForPrompt(instructions, 500)}\n\nTexte original :\n<texte>\n${sanitizeForPrompt(text, 10000)}\n</texte>`;
    const data = await callGroq70b([{ role: 'system', content: REFORMAT_SYSTEM }, { role: 'user', content: userContent }], { max_tokens: 1500, temperature: 0.3, module: 'reformat' });
    const raw = groqText(data);
    return raw || text;
  }

  let newVendor = vendorText, newInternal = internalText;
  if (target === 'vendor' || target === 'both') newVendor = await reformulate(vendorText);
  if (target === 'internal' || target === 'both') newInternal = await reformulate(internalText);

  history.push({ at: new Date().toISOString(), action: 'regenerate', target, instructions: instructions.slice(0, 200) });
  const update = { output_vendor_edited: target === 'vendor' || target === 'both' ? newVendor : row.output_vendor_edited, output_internal_edited: target === 'internal' || target === 'both' ? newInternal : row.output_internal_edited, version_history: history };
  const { error: upErr } = await supabase.from('jobs').update(update).eq('id', jobId);
  if (upErr) return res.status(500).json({ error: upErr.message });
  return res.json({ ok: true, output_vendor: target === 'vendor' || target === 'both' ? newVendor : vendorText, output_internal: target === 'internal' || target === 'both' ? newInternal : internalText, regen_used: regenCountForTarget + 1, regen_max: MAX_REGENERATIONS });
});

// POST /api/job/:id/send
router.post('/api/job/:id/send', requireAuth, mustHaveAgent, async (req, res) => {
  const jobId = req.params.id;
  const { recipient, method = 'copy' } = req.body || {};
  if (!recipient || !['vendor', 'internal', 'both'].includes(recipient)) return res.status(400).json({ error: 'recipient (vendor|internal|both) requis.' });
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { data: row, error: fetchErr } = await supabase.from('jobs').select('*').eq('id', jobId).single();
  if (fetchErr || !row) return res.status(404).json({ error: 'Job introuvable.' });
  if (row.status !== 'DONE') return res.status(400).json({ error: 'Job non terminé.' });
  const status = row.agent_status || 'GENERATED';
  if (status !== 'VALIDATED' && status !== 'MODIFIED') return res.status(400).json({ error: 'Validez d\'abord le compte-rendu.' });

  const vendorText = row.output_vendor_edited ?? row.output_vendor ?? '';
  const internalText = row.output_internal_edited ?? row.output_internal ?? '';
  const sentAt = new Date().toISOString();
  const sendLog = Object.assign({}, row.send_log || {}, { last_send: { at: sentAt, recipient, method }, [recipient]: (row.send_log && row.send_log[recipient]) ? row.send_log[recipient] : [] });
  if (!Array.isArray(sendLog[recipient])) sendLog[recipient] = [];
  sendLog[recipient].push({ at: sentAt, method });
  const { error: upErr } = await supabase.from('jobs').update({ agent_status: 'SENT', send_log: sendLog }).eq('id', jobId);
  if (upErr) return res.status(500).json({ error: upErr.message });
  if (method === 'email') return res.json({ ok: true, message: 'Envoi email (non implémenté MVP).', sent_at: sentAt });
  return res.json({ ok: true, method: 'copy', sent_at: sentAt, vendor_text: recipient === 'vendor' || recipient === 'both' ? vendorText : null, internal_text: recipient === 'internal' || recipient === 'both' ? internalText : null });
});

// POST /api/job/:id/save-edited
router.post('/api/job/:id/save-edited', requireAuth, mustHaveAgent, async (req, res) => {
  const jobId = req.params.id;
  const { output_vendor_edited, output_internal_edited } = req.body || {};
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { data: row, error: fetchErr } = await supabase.from('jobs').select('id, status, version_history').eq('id', jobId).single();
  if (fetchErr || !row) return res.status(404).json({ error: 'Job introuvable.' });
  if (row.status !== 'DONE') return res.status(400).json({ error: 'Job non terminé.' });
  const update = {};
  const setVendor = typeof output_vendor_edited === 'string';
  const setInternal = typeof output_internal_edited === 'string';
  const vendorEmpty = setVendor && !output_vendor_edited.trim();
  const internalEmpty = setInternal && !output_internal_edited.trim();
  if (setVendor) update.output_vendor_edited = vendorEmpty ? null : output_vendor_edited.trim();
  if (setInternal) update.output_internal_edited = internalEmpty ? null : output_internal_edited.trim();
  const history = Array.isArray(row.version_history) ? row.version_history : [];
  if (vendorEmpty && internalEmpty) { update.agent_status = 'GENERATED'; history.push({ at: new Date().toISOString(), action: 'revert_to_original' }); }
  else { update.agent_status = 'MODIFIED'; history.push({ at: new Date().toISOString(), action: 'edited_manually' }); }
  update.version_history = history;
  const { error: upErr } = await supabase.from('jobs').update(update).eq('id', jobId);
  if (upErr) return res.status(500).json({ error: upErr.message });
  return res.json({ ok: true, agent_status: 'MODIFIED' });
});

// POST /api/analyze-chunk — Analyse IA temps réel pendant la dictée
router.post('/api/analyze-chunk', async (req, res) => {
  const { transcript } = req.body || {};
  if (!transcript || typeof transcript !== 'string' || transcript.trim().length < 20) {
    return res.json({ coup_de_coeur: false, points_negatifs: false, points_bloquants: false, budget: false, timing: false, concurrence: false, prochaine_etape: false });
  }
  const systemPrompt = `Tu es un assistant qui analyse le compte-rendu oral d'un agent immobilier après une visite. Analyse ce texte et détermine quels thèmes ont été abordés.
Réponds UNIQUEMENT en JSON valide :
{ "coup_de_coeur": boolean, "points_negatifs": boolean, "points_bloquants": boolean, "budget": boolean, "timing": boolean, "concurrence": boolean, "prochaine_etape": boolean }
Sois strict : false si le thème n'est pas clairement abordé.`;
  try {
    const data = await callGroq70b([{ role: 'system', content: systemPrompt }, { role: 'user', content: transcript.slice(0, 8000) }], { max_tokens: 200, temperature: 0.1, module: 'signal-check', timeout: 3000 });
    const raw = groqText(data) || '{}';
    const jsonStr4 = extractFirstJSON(raw);
    if (!jsonStr4) throw new Error('Pas de JSON');
    const parsed = JSON.parse(jsonStr4);
    return res.json({ coup_de_coeur: !!parsed.coup_de_coeur, points_negatifs: !!parsed.points_negatifs, points_bloquants: !!parsed.points_bloquants, budget: !!parsed.budget, timing: !!parsed.timing, concurrence: !!parsed.concurrence, prochaine_etape: !!parsed.prochaine_etape });
  } catch (err) {
    return res.json({ coup_de_coeur: false, points_negatifs: false, points_bloquants: false, budget: false, timing: false, concurrence: false, prochaine_etape: false });
  }
});

module.exports = router;
