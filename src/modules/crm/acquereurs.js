/**
 * routes/acquereurs.js
 * Routes Acquéreurs — refactoré : liste et analytics extraits en sous-routeurs
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');
const { getAdjustedScore } = require('../scoring/score');
const { validate } = require('../../../validation/mvp2-schemas');
const { addTagSchema } = require('../../../validation/mvp2-schemas');

// Sous-routeurs extraits
router.use('/', require('./acquereurs-list'));
router.use('/', require('./acquereurs-analytics'));

// GET /api/mvp2/acquereurs/search?q=string — Autocomplétion
router.get('/api/mvp2/acquereurs/search', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const q = String(req.query.q || '').trim().slice(0, 100);
  const qClean = q.replace(/[%_\\]/g, c => '\\' + c);
  if (q.length < 2) return res.json([]);
  try {
    let query = supabase
      .from('acquereurs')
      .select('id, nom, email, intention_score, statut_suivi, nombre_visites')
      .or(`nom.ilike.%${qClean}%,email.ilike.%${qClean}%`)
      .order('intention_score', { ascending: false })
      .limit(8);
    if (req.agentId) query = query.eq('agent_id', req.agentId);
    const { data, error } = await query;
    if (error) throw error;
    return res.json((data || []).map(a => ({
      id: a.id,
      nom: a.nom || null,
      email: a.email || null,
      intention_score: a.intention_score ?? null,
      statut_suivi: a.statut_suivi || null,
      nb_visites: a.nombre_visites ?? 0,
    })));
  } catch (err) {
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/acquereurs/export — Export CSV
router.get('/api/mvp2/acquereurs/export', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    let q = supabase.from('acquereurs').select('*').order('intention_score', { ascending: false });
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    let { data, error } = await q;
    if (error && /relation.*does not exist|42P01/i.test(error.message || '')) {
      q = supabase.from('dossiers_ab').select('*').order('intention_score', { ascending: false });
      if (req.agentId) q = q.eq('agent_id', req.agentId);
      const fallback = await q;
      data = fallback.data;
      error = fallback.error;
    }
    if (error) throw error;
    const rows = data || [];
    const escape = (v) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return /[,"\n\r]/.test(s) ? `"${s}"` : s;
    };
    const header = 'Nom,Email,Telephone,Score,Derniere_relance';
    const lines = rows.map((r) =>
      [escape(r.nom), escape(r.email), escape(r.telephone), escape(r.intention_score), escape(r.date_prochaine_relance)].join(',')
    );
    const csv = [header, ...lines].join('\n');
    const date = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=acquereurs-${date}.csv`);
    return res.send(csv);
  } catch (err) {
    console.error('❌ [MVP2] GET acquereurs/export:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// PATCH /api/mvp2/acquereur/:id
router.patch('/api/mvp2/acquereur/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!isValidUUID(req.params.id)) return res.status(400).json({ error: 'ID invalide.' });
  const allowed = ['statut_suivi', 'note_agent', 'telephone', 'budget_min', 'budget_max', 'prix_ideal', 'prix_max'];
  const updates = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      updates[key] = typeof req.body[key] === 'string' ? req.body[key].slice(0, 500) : req.body[key];
    }
  }
  const body = req.body || {};
  if (body.budget_ideal !== undefined) updates.budget_ideal = body.budget_ideal;
  if (body.profil_type !== undefined) updates.profil_type = Array.isArray(body.profil_type) ? body.profil_type : (() => { try { return JSON.parse(body.profil_type); } catch(_) { return body.profil_type; } })();
  if (body.points_forts !== undefined) updates.points_forts = Array.isArray(body.points_forts) ? body.points_forts : (() => { try { return JSON.parse(body.points_forts); } catch(_) { return body.points_forts; } })();
  if (body.points_vigilance !== undefined) updates.points_vigilance = Array.isArray(body.points_vigilance) ? body.points_vigilance : (() => { try { return JSON.parse(body.points_vigilance); } catch(_) { return body.points_vigilance; } })();
  if (body.criteres_consolides !== undefined) updates.criteres_consolides = Array.isArray(body.criteres_consolides) ? body.criteres_consolides : (() => { try { return JSON.parse(body.criteres_consolides); } catch(_) { return body.criteres_consolides; } })();
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'Aucun champ valide fourni.' });
  // Validation ranges
  var numFields = ['budget_min', 'budget_max', 'prix_ideal', 'prix_max', 'budget_ideal'];
  for (var nf of numFields) { if (updates[nf] !== undefined && updates[nf] !== null && (typeof updates[nf] !== 'number' || updates[nf] < 0)) return res.status(400).json({ error: nf + ' doit être un nombre positif.' }); }
  if (updates.intention_score !== undefined) { var sc = Number(updates.intention_score); if (isNaN(sc) || sc < 0 || sc > 10) return res.status(400).json({ error: 'intention_score doit être entre 0 et 10.' }); }
  updates.updated_at = new Date().toISOString();
  try {
    const { data, error } = await supabase
      .from('acquereurs')
      .update(updates)
      .eq('id', req.params.id)
      .eq('agent_id', req.agentId)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    return res.json(data);
  } catch (err) {
    console.error('❌ [MVP2] PATCH acquereur:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/acquereur/:id/tags
router.get('/api/mvp2/acquereur/:id/tags', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  try {
    let acqCheck = supabase.from('acquereurs').select('id').eq('id', acqId);
    if (req.agentId) acqCheck = acqCheck.eq('agent_id', req.agentId);
    const { data: acqExists } = await acqCheck.maybeSingle();
    if (!acqExists) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    const { data, error } = await supabase.from('acquereur_tags').select('tag_id').eq('acquereur_id', acqId);
    if (error) {
      if (error.code === '42P01' || /does not exist|relation.*not found/i.test(error.message || '')) return res.json([]);
      throw error;
    }
    const tagIds = (data || []).map((r) => r.tag_id).filter(Boolean);
    if (tagIds.length === 0) return res.json([]);
    const { data: tagsData } = await supabase.from('tags').select('id, label, couleur').in('id', tagIds);
    const tagMap = new Map((tagsData || []).map((t) => [t.id, t]));
    const tags = tagIds.map((tid) => ({ tag_id: tid, ...(tagMap.get(tid) || {}) }));
    return res.json(tags);
  } catch (err) {
    console.error('❌ [MVP2] GET acquereur tags:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// POST /api/mvp2/acquereur/:id/tags
router.post('/api/mvp2/acquereur/:id/tags', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  const val = validate(addTagSchema, req.body || {});
  if (!val.ok) return res.status(400).json({ error: val.error });
  const { tag_id } = val.data;
  try {
    let acqCheck = supabase.from('acquereurs').select('id').eq('id', acqId);
    if (req.agentId) acqCheck = acqCheck.eq('agent_id', req.agentId);
    const { data: acq, error: acqErr } = await acqCheck.maybeSingle();
    if (acqErr || !acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    const { error } = await supabase.from('acquereur_tags').insert({ acquereur_id: acqId, tag_id });
    if (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Ce tag est déjà assigné à cet acquéreur.' });
      if (error.code === '23503') return res.status(404).json({ error: 'Tag ou acquéreur introuvable.' });
      throw error;
    }
    return res.status(201).json({ success: true, acquereur_id: acqId, tag_id });
  } catch (err) {
    console.error('❌ [MVP2] POST acquereur tags:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/acquereur/:id — Profil complet
router.get('/api/mvp2/acquereur/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  if (!isValidUUID(acqId)) return res.status(400).json({ error: 'ID invalide' });
  try {
    let acqQ = supabase.from('acquereurs').select('*').eq('id', acqId);
    let jobsQ = supabase.from('jobs').select('id, acquereur_id, bien_id, status, agent_status, created_at, input_meta_json, structured_output, output_vendor, output_internal').eq('acquereur_id', acqId).order('created_at', { ascending: false });
    const tlQ = supabase.from('timeline_events').select('*').eq('acquereur_id', acqId).order('date_event', { ascending: false }).limit(20);
    if (req.agentId) { acqQ = acqQ.eq('agent_id', req.agentId); jobsQ = jobsQ.eq('agent_id', req.agentId); }
    const [acqResult, jobsResult, tlResult] = await Promise.all([acqQ.maybeSingle(), jobsQ, tlQ]);
    if (acqResult.error) throw acqResult.error;
    if (!acqResult.data) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    const timeline = (tlResult.data || []).map(e => ({ ...e, type_event: e.type_event || e.type || 'event', date_event: e.date_event || e.date || e.created_at, note: e.note || e.contenu || '' }));

    let actionsData = [];
    try {
      let actsQ = supabase.from('actions_suivi').select('*').eq('acquereur_id', acqId).order('created_at', { ascending: false });
      if (req.agentId) actsQ = actsQ.eq('agent_id', req.agentId);
      const actionsResult = await actsQ;
      actionsData = actionsResult.data || [];
    } catch (err) { console.warn('[acquereurs] actions_suivi query skip:', err.message); }

    const jobs = jobsResult.data || [];
    const bienIds = [...new Set(jobs.map(j => j.bien_id).filter(Boolean))];
    let bienMap = {};
    if (bienIds.length > 0) {
      const { data: biensData } = await supabase.from('biens').select('id, adresse').in('id', bienIds);
      (biensData || []).forEach(b => { bienMap[b.id] = b.adresse; });
    }
    const historique = jobs.map(j => ({
      ...j,
      bien_adresse: bienMap[j.bien_id] || j.input_meta_json?.adresse || null,
      intention_score: j.structured_output?.analyse_decision?.intention_score ?? j.intention_score ?? null,
      action_suggeree: j.structured_output?.action_immediate?.argumentaire ?? j.action_suggeree ?? null,
    }));

    let dossiersAb = [];
    try {
      let dabQ = supabase.from('dossiers_ab_enrichis').select('*').eq('acquereur_id', acqId);
      if (req.agentId) dabQ = dabQ.or(`agent_id.eq.${req.agentId},agent_id.is.null`);
      let { data: dabData, error: dabErr } = await dabQ;
      if (dabErr || !dabData) {
        let dabQ2 = supabase.from('dossiers_ab').select('id, bien_id, acquereur_id, agent_id').eq('acquereur_id', acqId);
        if (req.agentId) dabQ2 = dabQ2.or(`agent_id.eq.${req.agentId},agent_id.is.null`);
        const { data: dabData2 } = await dabQ2;
        const dabBienIds2 = [...new Set((dabData2 || []).map(d => d.bien_id).filter(Boolean))];
        let dabBienMap2 = {};
        if (dabBienIds2.length > 0) {
          const { data: dabBiens2 } = await supabase.from('biens').select('id, adresse').in('id', dabBienIds2);
          (dabBiens2 || []).forEach(b => { dabBienMap2[b.id] = b.adresse; });
        }
        dossiersAb = (dabData2 || []).map(d => {
          const lastAct = actionsData.find(a => a.statut === 'fait' && a.bien_id === d.bien_id);
          const adj = getAdjustedScore({ score_brut: d.intention_score, statut: d.statut, derniere_activite: d.date_derniere_visite || lastAct?.date_prevue || null });
          return { ...d, bien_adresse: dabBienMap2[d.bien_id] || null, ...adj };
        });
        return res.json({ acquereur: acqResult.data, historique_visites: historique, dossiers_ab: dossiersAb, actions: actionsData, timeline });
      }
      const dabBienIds = [...new Set((dabData || []).map(d => d.bien_id).filter(Boolean))];
      let dabBienMap = {};
      if (dabBienIds.length > 0) {
        const { data: dabBiens } = await supabase.from('biens').select('id, adresse').in('id', dabBienIds);
        (dabBiens || []).forEach(b => { dabBienMap[b.id] = b.adresse; });
      }
      dossiersAb = (dabData || []).map(d => ({ ...d, bien_adresse: dabBienMap[d.bien_id] || null }));
    } catch (err) { console.warn('[acquereurs] dossiers_ab enrichment skip:', err.message); }

    // Enrichir dossiers avec score ajusté
    const dossiersEnrichis = dossiersAb.map(d => {
      const lastAction = actionsData.find(a => a.statut === 'fait' && a.bien_id === d.bien_id);
      const lastDate = d.derniere_visite_at || d.date_derniere_visite || lastAction?.date_prevue || null;
      const adj = getAdjustedScore({ score_brut: d.intention_score, statut: d.statut, derniere_activite: lastDate });
      return { ...d, ...adj };
    });

    return res.json({ acquereur: acqResult.data, historique_visites: historique, dossiers_ab: dossiersEnrichis, actions: actionsData, timeline });
  } catch (err) {
    console.error('❌ [MVP2] GET acquereur:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/acquereur/:id/actions
router.get('/api/mvp2/acquereur/:id/actions', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  if (!isValidUUID(acqId)) return res.status(400).json({ error: 'ID invalide' });
  try {
    const { data, error } = await supabase
      .from('actions_suivi')
      .select('*')
      .eq('acquereur_id', acqId)
      .order('date_prevue', { ascending: true });
    if (error) return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
    return res.json({ actions: data || [] });
  } catch (err) {
    console.error('❌ [MVP2] GET acquereur/:id/actions:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

module.exports = router;
