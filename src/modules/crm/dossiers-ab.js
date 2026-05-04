/**
 * routes/dossiers-ab.js
 * Routes Dossiers AB (Acquéreur × Bien)
 * Refactoré : update-situation et cr-suivi extraits en sous-routeurs
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');
const { validateGeneric } = require('../../../validation/mvp2-schemas');
const { timelineEventSchema, dossierUpdateSchema } = require('../../../validation/mvp2-schemas');
const { genererRelance, findDossierByAcqBien } = require('../relance/relance-pipeline');
const { getAdjustedScore } = require('../scoring/score');
const { sanitizeForPrompt } = require('../../shared/helpers');

// Rate limiter simple pour generer-relance (2 appels/min/agent)
const _relanceLimits = new Map();
function checkRelanceLimit(agentId) {
  const key = agentId || 'anon';
  const now = Date.now();
  const entry = _relanceLimits.get(key);
  if (!entry || now > entry.resetAt) { _relanceLimits.set(key, { count: 1, resetAt: now + 60000 }); return false; }
  entry.count++;
  return entry.count > 2;
}

// Sous-routeurs extraits
router.use('/', require('./dossier-situation'));
router.use('/', require('./dossier-cr-suivi'));
router.use('/', require('./dossier-nego'));

// GET /api/mvp2/dossier/:id — Dossier complet + timeline + actions_suggerees
router.get('/api/mvp2/dossier/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide' });
  try {
    let dossQ = supabase.from('dossiers_ab').select('*').eq('id', dossierId);
    if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
    const { data: dossier, error: dossErr } = await dossQ.single();
    if (dossErr || !dossier) return res.status(404).json({ error: 'Dossier introuvable.' });

    let acqData = null;
    if (dossier.acquereur_id) {
      let acqQ = supabase.from('acquereurs').select('*').eq('id', dossier.acquereur_id);
      if (req.agentId) acqQ = acqQ.eq('agent_id', req.agentId);
      const { data: acq } = await acqQ.single();
      acqData = acq;
    }
    let bienData = null;
    if (dossier.bien_id) {
      let bienQ = supabase.from('biens').select('*').eq('id', dossier.bien_id);
      if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
      const { data: bien } = await bienQ.single();
      bienData = bien;
    }

    // Timeline
    let timeline = [];
    let tlDosQ = supabase.from('timeline_events').select('*').eq('dossier_ab_id', dossierId).order('date_event', { ascending: false });
    if (req.agentId) tlDosQ = tlDosQ.eq('agent_id', req.agentId);
    const { data: tlDossier } = await tlDosQ;
    if (tlDossier && tlDossier.length > 0) { timeline = tlDossier; }
    else if (dossier.acquereur_id && dossier.bien_id) {
      let tlAbQ = supabase.from('timeline_events').select('*').eq('acquereur_id', dossier.acquereur_id).eq('bien_id', dossier.bien_id).order('date_event', { ascending: false });
      if (req.agentId) tlAbQ = tlAbQ.eq('agent_id', req.agentId);
      const { data: tlAcqBien } = await tlAbQ;
      timeline = tlAcqBien || [];
    }

    // Actions
    let actions = [];
    if (dossier.acquereur_id) {
      let actQ = supabase.from('actions_suivi').select('*').eq('acquereur_id', dossier.acquereur_id).order('date_prevue', { ascending: true });
      if (req.agentId) actQ = actQ.eq('agent_id', req.agentId);
      const { data: acts } = await actQ;
      actions = acts || [];
    }

    // Dernier job
    let lastJob = null;
    if (dossier.dernier_job_id) {
      let jobQ = supabase.from('jobs').select('id, output_vendor, output_internal, structured_output, created_at, input_meta_json').eq('id', dossier.dernier_job_id);
      if (req.agentId) jobQ = jobQ.eq('agent_id', req.agentId);
      const { data: job } = await jobQ.single();
      lastJob = job;
    }

    // Score ajusté par inactivité
    const lastActivity = timeline[0]?.date_event || timeline[0]?.date || actions.find(a => a.statut === 'fait')?.date_prevue || null;
    const adjusted = getAdjustedScore({ score_brut: dossier.intention_score, statut: dossier.statut, derniere_activite: lastActivity });

    return res.json({ dossier: { ...dossier, ...adjusted }, acquereur: acqData, bien: bienData, timeline, actions, last_job: lastJob });
  } catch (err) {
    console.error('❌ [MVP2] GET dossier:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// POST /api/mvp2/dossier/:id/event — Ajouter un event timeline
router.post('/api/mvp2/dossier/:id/event', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide.' });
  const val = validateGeneric(timelineEventSchema, req.body || {});
  if (!val.ok) return res.status(400).json({ error: val.error });
  try {
    let dosQ = supabase.from('dossiers_ab').select('acquereur_id, bien_id').eq('id', dossierId);
    if (req.agentId) dosQ = dosQ.eq('agent_id', req.agentId);
    const { data: dossier } = await dosQ.single();
    if (!dossier) return res.status(404).json({ error: 'Dossier introuvable.' });
    const payload = { dossier_ab_id: dossierId, acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id, type: val.data.type || 'note', type_event: val.data.type_event || val.data.type || 'note', date: new Date().toISOString(), date_event: new Date().toISOString(), note: val.data.note || '', agent_id: req.agentId, source: val.data.source || 'agent' };
    const { data, error } = await supabase.from('timeline_events').insert(payload).select().single();
    if (error) throw error;
    // Maj statut dossier si type significatif
    if (['contre_visite', 'offre', 'compromis', 'acte_final'].includes(val.data.type_event)) {
      let updQ = supabase.from('dossiers_ab').update({ statut: val.data.type_event }).eq('id', dossierId);
      if (req.agentId) updQ = updQ.eq('agent_id', req.agentId);
      const { error: errUpd1 } = await updQ;
      if (errUpd1) console.error('[DOSSIER] ✗ update statut dossier:', errUpd1.message);
    }
    return res.status(201).json(data);
  } catch (err) {
    console.error('❌ [MVP2] POST dossier event:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// PATCH /api/mvp2/dossier/:id — Maj champs dossier
router.patch('/api/mvp2/dossier/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide.' });
  const allowed = ['intention_score', 'statut', 'points_forts', 'points_faibles', 'objections'];
  const updates = {};
  for (const key of allowed) { if (req.body[key] !== undefined) updates[key] = req.body[key]; }
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Aucun champ.' });
  try {
    let q = supabase.from('dossiers_ab').update(updates).eq('id', dossierId);
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    const { data, error } = await q.select().single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Dossier introuvable.' });
    return res.json(data);
  } catch (err) {
    console.error('❌ [MVP2] PATCH dossier:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// GET /api/mvp2/dossier/:id/timeline
router.get('/api/mvp2/dossier/:id/timeline', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide.' });
  try {
    let tlQ = supabase.from('timeline_events').select('*').eq('dossier_ab_id', dossierId).order('date_event', { ascending: false });
    if (req.agentId) tlQ = tlQ.eq('agent_id', req.agentId);
    const { data, error } = await tlQ;
    if (error) throw error;
    return res.json({ events: data || [] });
  } catch (err) {
    console.error('❌ [MVP2] GET dossier timeline:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// GET /api/mvp2/dossier/:acqId/:bienId/timeline
router.get('/api/mvp2/dossier/:acqId/:bienId/timeline', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { acqId, bienId } = req.params;
  try {
    let tlQ = supabase.from('timeline_events').select('*').eq('acquereur_id', acqId).eq('bien_id', bienId).order('date_event', { ascending: false });
    if (req.agentId) tlQ = tlQ.eq('agent_id', req.agentId);
    let { data, error } = await tlQ;
    if (error) throw error;
    if (!data || data.length === 0) {
      let dosQ = supabase.from('dossiers_ab').select('id').eq('acquereur_id', acqId).eq('bien_id', bienId);
      if (req.agentId) dosQ = dosQ.eq('agent_id', req.agentId);
      const { data: dos, error: dosErr } = await dosQ.maybeSingle();
      if (dosErr) throw dosErr;
      if (dos?.id) {
        let tlDosQ = supabase.from('timeline_events').select('*').eq('dossier_ab_id', dos.id).order('date_event', { ascending: false });
        if (req.agentId) tlDosQ = tlDosQ.eq('agent_id', req.agentId);
        const { data: tlDos, error: tlErr } = await tlDosQ;
        if (tlErr) throw tlErr;
        data = tlDos || [];
      }
    }
    const normalized = (data || []).map(function(e) {
      return { ...e, type_event: e.type_event || e.type || 'event', date_event: e.date_event || e.date || e.created_at, note: e.note || e.contenu || '' };
    });
    return res.json(normalized);
  } catch (err) {
    console.error('❌ [MVP2] GET dossier acq/bien timeline:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// GET /api/mvp2/dossier/:acqId/:bienId/crs
router.get('/api/mvp2/dossier/:acqId/:bienId/crs', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { acqId, bienId } = req.params;
  try {
    const dossier = await findDossierByAcqBien(acqId, bienId, req.agentId);
    if (!dossier || !dossier.dernier_job_id) return res.json({ cr_vendeur: null, cr_interne: null });
    let jobQ = supabase.from('jobs').select('output_vendor, output_internal, output_vendor_edited, output_internal_edited').eq('id', dossier.dernier_job_id);
    if (req.agentId) jobQ = jobQ.eq('agent_id', req.agentId);
    const { data: job } = await jobQ.single();
    return res.json({ cr_vendeur: job?.output_vendor_edited || job?.output_vendor || null, cr_interne: job?.output_internal_edited || job?.output_internal || null });
  } catch (err) {
    console.error('❌ [MVP2] GET crs:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// POST /api/mvp2/dossier/:acqId/:bienId/timeline-event
router.post('/api/mvp2/dossier/:acqId/:bienId/timeline-event', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { acqId, bienId } = req.params;
  const val = validateGeneric(timelineEventSchema, req.body || {});
  if (!val.ok) return res.status(400).json({ error: val.error });
  try {
    const dossier = await findDossierByAcqBien(acqId, bienId, req.agentId);
    const payload = { acquereur_id: acqId, bien_id: bienId, type: val.data.type || 'note', type_event: val.data.type_event || val.data.type || 'note', date: new Date().toISOString(), date_event: new Date().toISOString(), note: val.data.note || '', agent_id: req.agentId, source: val.data.source || 'agent' };
    if (dossier) payload.dossier_ab_id = dossier.id;
    const { data, error } = await supabase.from('timeline_events').insert(payload).select().single();
    if (error) throw error;
    return res.status(201).json(data);
  } catch (err) {
    console.error('❌ [MVP2] POST timeline-event:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// POST /api/mvp2/dossier/:acqId/:bienId/generer-relance — Proxy vers relance-pipeline
router.post('/api/mvp2/dossier/:acqId/:bienId/generer-relance', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });
  if (checkRelanceLimit(req.agentId)) return res.status(429).json({ error: 'Trop de requêtes. Réessayez dans 1 minute.' });
  const { acqId, bienId } = req.params;
  const isUUID = s => /^[0-9a-f-]{36}$/i.test(s || '');
  if (!isUUID(acqId) || !isUUID(bienId)) return res.status(400).json({ error: 'UUIDs invalides.' });
  try {
    const instructions = req.body?.instructions ? sanitizeForPrompt(String(req.body.instructions), 500) : null;
    const result = await genererRelance(acqId, bienId, { agentId: req.agentId, instructions });
    return res.json(result);
  } catch (err) {
    console.error('❌ [MVP2] POST generer-relance:', err?.message || err, err?.stack?.split('\n').slice(0,3).join('\n'));
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

module.exports = router;
