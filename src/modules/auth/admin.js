/**
 * routes/admin.js
 * Endpoints d'administration : diagnostic, backfill-*, seed-action, set-bien
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');
const { enrichirStructuredOutputDictee, upsertAcquereurFromJob, linkBienToJob } = require('../pipeline/pipeline');
const { seedActionSchema, backfillAcquereurIdsSchema, validate } = require('../../../validation/mvp2-schemas');

// GET /api/mvp2/diagnostic
router.get('/diagnostic', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const out = { ok: false, jobs: {}, acquereurs: {}, actions_suivi: {}, dossiers_ab: {}, seed_test: null };
  const jq = () => { let q = supabase.from('jobs').select('*', { count: 'exact', head: true }); if (req.agentId) q = q.eq('agent_id', req.agentId); return q; };
  try {
    const { count: jobsTotal } = await jq();
    let jobsDoneQ = supabase.from('jobs').select('*', { count: 'exact', head: true }).eq('status', 'DONE');
    if (req.agentId) jobsDoneQ = jobsDoneQ.eq('agent_id', req.agentId);
    const { count: jobsDone } = await jobsDoneQ;
    let jobsWithAcqQ = supabase.from('jobs').select('*', { count: 'exact', head: true }).eq('status', 'DONE').not('acquereur_id', 'is', null);
    if (req.agentId) jobsWithAcqQ = jobsWithAcqQ.eq('agent_id', req.agentId);
    const { count: jobsWithAcq } = await jobsWithAcqQ;
    let sampleQ = supabase.from('jobs').select('id, status, acquereur_id').eq('status', 'DONE').not('acquereur_id', 'is', null).limit(1).maybeSingle();
    if (req.agentId) sampleQ = sampleQ.eq('agent_id', req.agentId);
    const { data: sampleJob } = await sampleQ;
    out.jobs = { total: jobsTotal ?? 0, done: jobsDone ?? 0, done_with_acquereur: jobsWithAcq ?? 0, sample: sampleJob };

    let acqQ = supabase.from('acquereurs').select('*', { count: 'exact', head: true });
    if (req.agentId) acqQ = acqQ.eq('agent_id', req.agentId);
    const { count: acqTotal } = await acqQ;
    out.acquereurs = { total: acqTotal };

    let actQ = supabase.from('actions_suivi').select('id');
    if (req.agentId) actQ = actQ.eq('agent_id', req.agentId);
    const { data: actionsData, error: actionsErr } = await actQ;
    out.actions_suivi = { count: actionsData?.length ?? 0, error: actionsErr?.message || null };

    let dossQ = supabase.from('dossiers_ab').select('acquereur_id');
    if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
    const { data: dossiersData, error: dossiersErr } = await dossQ;
    out.dossiers_ab = { count: dossiersData?.length ?? 0, error: dossiersErr?.message || null };

    if (jobsWithAcq > 0) {
      out.seed_test = { ready: true, job_id: sampleJob?.id, action: 'POST /api/mvp2/seed-action pour créer une action' };
    } else {
      out.seed_test = { ready: false, error: 'Aucun job DONE avec acquereur_id', action: 'Upload avec Contact acquéreur → attends DONE' };
    }
    out.ok = true;
    return res.json(out);
  } catch (e) {
    out.error = e.message;
    return res.json(out);
  }
});

// POST /api/mvp2/backfill-job/:jobId — Enrichit un job dictée et upserte l'acquéreur
router.post('/backfill-job/:jobId', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });

  const { jobId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: 'jobId UUID invalide.' });

  try {
    const { data: job, error: jobErr } = await supabase
      .from('jobs')
      .select('id, structured_output, input_meta_json, agent_id')
      .eq('id', jobId)
      .single();
    if (jobErr || !job) return res.status(404).json({ error: 'Job introuvable.' });

    const bullets = job.structured_output?.dictee_bullets || job.structured_output?.bullets;
    if (!bullets || !Array.isArray(bullets) || bullets.length === 0) {
      return res.status(400).json({ error: 'Pas de dictee_bullets dans ce job.' });
    }

    console.log(`[backfill] job ${jobId} — ${bullets.length} bullets → enrichissement Groq...`);
    const enrichi = await enrichirStructuredOutputDictee(bullets);
    console.log('[backfill] enrichissement OK — champs:', Object.keys(enrichi).join(', '));

    const mergedOutput = { ...job.structured_output, ...enrichi };
    const { error: updateErr } = await supabase
      .from('jobs')
      .update({ structured_output: mergedOutput })
      .eq('id', jobId);
    if (updateErr) throw updateErr;

    const meta = job.input_meta_json || {};
    if (!meta.nom_acquereur && enrichi.profil_social?.nom) meta.nom_acquereur = enrichi.profil_social.nom;

    console.log('[backfill] upsertAcquereurFromJob...');
    await upsertAcquereurFromJob(jobId, mergedOutput, meta);

    const { data: updatedJob } = await supabase
      .from('jobs')
      .select('acquereur_id')
      .eq('id', jobId)
      .single();

    const champsMisAJour = Object.keys(enrichi).filter(k => enrichi[k] !== null && enrichi[k] !== undefined);
    console.log(`[backfill] ✅ done — acquereur rattaché: ${updatedJob?.acquereur_id ? 'oui' : 'non'}`);
    return res.json({ ok: true, acquereur_id: updatedJob?.acquereur_id, champs_mis_a_jour: champsMisAJour });
  } catch (err) {
    console.error('❌ [backfill-job]', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// POST /api/mvp2/backfill-acquereur-ids — Lie jobs.acquereur_id aux acquereurs (1 fois)
router.post('/backfill-acquereur-ids', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const val = validate(backfillAcquereurIdsSchema, req.body || {});
  if (!val.ok) return res.status(400).json({ error: val.error });
  try {
    let acqQ = supabase.from('acquereurs').select('id, derniere_visite_id').not('derniere_visite_id', 'is', null);
    if (req.agentId) acqQ = acqQ.eq('agent_id', req.agentId);
    const { data: acquereurs } = await acqQ;
    let updated = 0;
    for (const a of acquereurs || []) {
      const { error } = await supabase.from('jobs').update({ acquereur_id: a.id }).eq('id', a.derniere_visite_id).is('acquereur_id', null);
      if (!error) updated++;
    }
    return res.json({ ok: true, updated, total: acquereurs?.length || 0 });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// POST /api/mvp2/jobs/:jobId/set-bien — Associer un bien à un job existant + créer le dossier AB
router.post('/jobs/:jobId/set-bien', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const jobId = req.params.jobId;
  if (!isValidUUID(jobId)) return res.status(400).json({ error: 'ID job invalide' });
  const { adresse, bien_id } = req.body || {};
  if (!adresse && !bien_id) return res.status(400).json({ error: 'adresse ou bien_id requis' });
  try {
    const { data: job, error: jobErr } = await supabase.from('jobs')
      .select('id, acquereur_id, bien_id, agent_id, structured_output, input_meta_json')
      .eq('id', jobId).single();
    if (jobErr || !job) return res.status(404).json({ error: 'Job introuvable' });

    if (bien_id) {
      await supabase.from('jobs').update({ bien_id }).eq('id', jobId);
      console.log('✅ [set-bien] bien_id direct:', { jobId, bien_id });
    } else {
      await linkBienToJob(jobId, { adresse, agent_id: job.agent_id });
    }

    const { data: updatedJob } = await supabase.from('jobs').select('bien_id, acquereur_id').eq('id', jobId).single();
    if (!updatedJob?.bien_id) return res.status(400).json({ error: 'Bien non lié après tentative', adresse, bien_id });

    const meta = job.input_meta_json || {};
    await upsertAcquereurFromJob(jobId, job.structured_output || {}, meta);
    console.log('✅ [set-bien] dossier AB créé:', { jobId, bien_id: updatedJob.bien_id });

    return res.json({ success: true, jobId, bien_id: updatedJob.bien_id });
  } catch (err) {
    console.error('❌ [set-bien]', { jobId, error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/mvp2/backfill-dossiers-ab — Crée les dossiers_ab manquants depuis les jobs existants
router.post('/backfill-dossiers-ab', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    let q = supabase.from('jobs')
      .select('id, acquereur_id, bien_id, agent_id')
      .eq('status', 'DONE')
      .not('acquereur_id', 'is', null)
      .not('bien_id', 'is', null);
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    const { data: jobs, error } = await q;
    if (error) throw error;
    let created = 0, skipped = 0, errors = 0;
    for (const job of jobs || []) {
      const payload = { acquereur_id: job.acquereur_id, bien_id: job.bien_id };
      if (job.agent_id) payload.agent_id = job.agent_id;
      const { error: uErr } = await supabase.from('dossiers_ab')
        .upsert(payload, { onConflict: 'acquereur_id,bien_id', ignoreDuplicates: false });
      if (uErr) { errors++; console.error('❌ backfill dossier_ab:', uErr.message); }
      else created++;
    }
    console.log(`✅ [backfill-dossiers-ab] ${created} upsertés, ${errors} erreurs sur ${jobs?.length} jobs`);
    return res.json({ ok: true, jobs_processed: jobs?.length || 0, upserted: created, errors });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// POST /api/mvp2/seed-action
router.post('/seed-action', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const val = validate(seedActionSchema, req.body || {});
  if (!val.ok) return res.status(400).json({ error: val.error });
  try {
    let jobQ = supabase.from('jobs').select('id, acquereur_id, bien_id, created_at, agent_id').eq('status', 'DONE').not('acquereur_id', 'is', null).limit(1);
    if (req.agentId) jobQ = jobQ.eq('agent_id', req.agentId);
    const { data: job, error: jobErr } = await jobQ.single();

    if (jobErr || !job) {
      return res.status(404).json({ error: 'Pas de job avec acquereur_id. Faire backfill d\'abord.' });
    }

    const agentId = job.agent_id || req.agentId;
    const { data, error } = await supabase
      .from('actions_suivi')
      .insert({
        acquereur_id: job.acquereur_id,
        bien_id: job.bien_id,
        job_id: job.id,
        agent_id: agentId,
        type: 'relance_prix',
        type_action: 'relance_prix',
        delai: 'J+2',
        date_prevue: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
        statut: 'a_faire',
        priorite: 'haute',
        argumentaire: 'Relance test après visite',
        objet_email_suggere: 'Suite à notre visite',
      })
      .select()
      .single();

    if (error) throw error;
    return res.json({ ok: true, action: data });
  } catch (err) {
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// POST /api/mvp2/seed-acquereur — Créer un acquéreur pour le seed démo
router.post('/seed-acquereur', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { nom, type_acheteur, prix_max, intention_score, statut_suivi, nombre_visites, action_suggeree } = req.body || {};
  if (!nom) return res.status(400).json({ error: 'nom requis.' });
  try {
    const payload = { nom, type_acheteur: type_acheteur || null, prix_max: prix_max || null, intention_score: intention_score ?? 5, statut_suivi: statut_suivi || 'tiede', nombre_visites: nombre_visites || 0, action_suggeree: action_suggeree || null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
    if (req.agentId) payload.agent_id = req.agentId;
    const { data, error } = await supabase.from('acquereurs').insert(payload).select('id, nom').single();
    if (error) throw error;
    return res.status(201).json(data);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Acquéreur existe déjà.' });
    console.error('❌ [SEED] seed-acquereur:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
