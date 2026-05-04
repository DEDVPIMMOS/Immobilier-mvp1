/**
 * routes/acquereurs-analytics.js
 * Endpoints IA/analytique acquéreurs : prochain-move, critères consolidés, score history
 * Extrait depuis acquereurs.js
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID, sanitizeForPrompt, groqFetch } = require('../../shared/helpers');

const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

// Cache en mémoire (1h par acquéreur)
const _prochainMoveCache = new Map();

// GET /api/mvp2/acquereur/:id/prochain-move
router.get('/api/mvp2/acquereur/:id/prochain-move', async (req, res) => {
  const { id } = req.params;
  if (!isValidUUID(id)) return res.status(400).json({ error: 'Invalid UUID' });

  const cached = _prochainMoveCache.get(id);
  if (cached && Date.now() - cached.ts < 3600000) return res.json(cached.data);

  try {
    let jobsQ = supabase
      .from('jobs')
      .select('transcription, cr_vendeur, cr_interne, created_at')
      .eq('acquereur_id', id)
      .order('created_at', { ascending: false })
      .limit(3);
    if (req.agentId) jobsQ = jobsQ.eq('agent_id', req.agentId);
    const { data: jobs, error: jobsErr } = await jobsQ;
    if (jobsErr) throw jobsErr;

    let acqQ = supabase
      .from('acquereurs')
      .select('prenom, nom, profil_type, budget_max')
      .eq('id', id);
    if (req.agentId) acqQ = acqQ.eq('agent_id', req.agentId);
    const { data: acq } = await acqQ.single();

    if (!jobs || jobs.length === 0) return res.json({ move: null });

    const crTextes = jobs.map(j => j.cr_interne || j.cr_vendeur || j.transcription || '').filter(Boolean).join('\n\n---\n\n');
    const profilStr = acq ? `${acq.prenom || ''} ${acq.nom || ''}, profil: ${JSON.stringify(acq.profil_type)}` : 'acquéreur';

    const prompt = `Tu es un expert en négociation immobilière. Analyse ces comptes rendus de visites pour ${sanitizeForPrompt(profilStr, 300)} et génère en 1-2 phrases concises le prochain move optimal pour conclure la vente ou avancer la négociation.\n\nCRs:\n${sanitizeForPrompt(crTextes, 8000)}\n\nRéponds uniquement avec le prochain move, sans introduction.`;

    const groqRes = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 150,
        temperature: 0.7,
      }),
    });
    if (!groqRes.ok) throw new Error('Groq: ' + (await groqRes.text()));
    const groqData = await groqRes.json();

    const move = groqData.choices[0]?.message?.content?.trim() || null;
    const result = { move, generated_at: new Date().toISOString() };
    _prochainMoveCache.set(id, { data: result, ts: Date.now() });
    res.json(result);
  } catch(e) {
    console.error('prochain-move error:', e.message);
    res.json({ move: null });
  }
});

// GET /api/mvp2/acquereur/:id/criteres-consolides
router.get('/api/mvp2/acquereur/:id/criteres-consolides', async (req, res) => {
  const { id } = req.params;
  if (!isValidUUID(id)) return res.status(400).json({ error: 'Invalid UUID' });

  try {
    let jobsQ = supabase
      .from('jobs')
      .select('points_forts, criteres_detectes, themes_detectes')
      .eq('acquereur_id', id);
    if (req.agentId) jobsQ = jobsQ.eq('agent_id', req.agentId);
    const { data: jobs, error } = await jobsQ;
    if (error) throw error;

    if (!jobs || jobs.length === 0) return res.json({ criteres: [], nb_visites: 0 });

    const freq = {};
    jobs.forEach(job => {
      const all = [
        ...(Array.isArray(job.points_forts) ? job.points_forts : []),
        ...(Array.isArray(job.criteres_detectes) ? job.criteres_detectes : []),
        ...(Array.isArray(job.themes_detectes) ? job.themes_detectes : []),
      ];
      all.forEach(c => {
        const key = (c || '').toLowerCase().trim();
        if (key) freq[key] = (freq[key] || 0) + 1;
      });
    });

    const criteres = Object.entries(freq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([k]) => k);

    res.json({ criteres, nb_visites: jobs.length });
  } catch(e) {
    console.error('criteres-consolides error:', e.message);
    res.status(500).json({ error: 'Erreur interne.' });
  }
});

// GET /api/mvp2/acquereur/:id/score-history
router.get('/api/mvp2/acquereur/:id/score-history', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  try {
    if (req.agentId) {
      const { data: acq } = await supabase.from('acquereurs').select('id').eq('id', acqId).eq('agent_id', req.agentId).single();
      if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    }
    const { data, error } = await supabase
      .from('acquereur_score_history')
      .select('score, raison_changement, created_at')
      .eq('acquereur_id', acqId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|relation.*not found|Could not find/i.test(error.message || '')) {
        let dosQ = supabase
          .from('dossiers_ab')
          .select('intention_score, created_at')
          .eq('acquereur_id', acqId)
          .not('intention_score', 'is', null)
          .order('created_at', { ascending: true });
        if (req.agentId) dosQ = dosQ.eq('agent_id', req.agentId);
        const { data: dossiers } = await dosQ;
        return res.json((dossiers || []).map(d => ({ date: d.created_at, score: d.intention_score, raison_changement: 'visite' })));
      }
      throw error;
    }
    if (!data || data.length === 0) {
      let dosQ = supabase
        .from('dossiers_ab')
        .select('intention_score, created_at')
        .eq('acquereur_id', acqId)
        .not('intention_score', 'is', null)
        .order('created_at', { ascending: true });
      if (req.agentId) dosQ = dosQ.eq('agent_id', req.agentId);
      const { data: dossiers } = await dosQ;
      if (dossiers && dossiers.length > 0) {
        return res.json(dossiers.map(d => ({ date: d.created_at, score: d.intention_score, raison_changement: 'visite' })));
      }
    }
    const formatted = (data || []).map((r) => ({ date: r.created_at, score: r.score, raison_changement: r.raison_changement }));
    return res.json(formatted);
  } catch (err) {
    console.error('❌ [MVP2] GET score-history:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

module.exports = router;
