const express = require('express');
const { patchActionSchema, validate } = require('../validation/mvp2-schemas');

module.exports = function(app) {
  const router = express.Router();
  
  // Récupérer les shared functions depuis app.locals
  const { supabase, requireAuth, mustHaveAgent, callLLMChat, updateJob, calculatePriorite, calculateNextDate, linkBienToJob, upsertAcquereurFromJob, ensureInitialAction, detectHallucination } = app.locals;

  // GET /api/mvp2/diagnostic — État complet pour debug
  router.get('/diagnostic', requireAuth, mustHaveAgent, async (req, res) => {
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

  // POST /backfill-acquereur-ids — Lie jobs.acquereur_id aux acquereurs (1 fois)
  router.post('/backfill-acquereur-ids', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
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

  // POST /seed-action
  router.post('/seed-action', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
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
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /actions?date=YYYY-MM-DD
  router.get('/actions', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      const dateParam = req.query.date || new Date().toISOString().split('T')[0];
      const dateFin = new Date(dateParam + 'T23:59:59.999Z');

      let query = supabase.from('actions_suivi').select('*');
      if (req.agentId) query = query.eq('agent_id', req.agentId);
      const { data: rawActions, error } = await query;

      if (error) throw error;

      const includeDone = req.query.include_done === '1' || req.query.include_done === 'true';
      const statutCol = (a) => a.statut ?? a.status;
      const datePrevueCol = (a) => a.date_prevue ?? a.date_prevue_scheduled;
      const actions = (rawActions || []).filter((a) => {
        if (!includeDone && statutCol(a) && statutCol(a) !== 'a_faire' && statutCol(a) !== 'pending') return false;
        const dp = datePrevueCol(a);
        if (!dp) return true;
        return new Date(dp) <= dateFin;
      }).sort((a, b) => {
        const da = datePrevueCol(a) ? new Date(datePrevueCol(a)) : new Date(0);
        const db = datePrevueCol(b) ? new Date(datePrevueCol(b)) : new Date(0);
        return da - db;
      });

      const formatted = [];
      for (const a of actions) {
        let acquereur = {};
        let bien = {};
        let job = {};
        let dossier_ab_id = null;
        if (a.acquereur_id) {
          const { data: acq } = await supabase.from('acquereurs').select('nom, email, telephone, intention_score').eq('id', a.acquereur_id).single();
          if (acq) acquereur = acq;
        }
        if (a.bien_id) {
          const { data: b } = await supabase.from('biens').select('adresse').eq('id', a.bien_id).single();
          if (b) bien = b;
        }
        if (a.job_id) {
          const { data: j } = await supabase.from('jobs').select('output_vendor, created_at').eq('id', a.job_id).single();
          if (j) job = j;
        }
        if (a.acquereur_id && a.bien_id) {
          let dQ = supabase.from('dossier_ab').select('id').eq('acquereur_id', a.acquereur_id).eq('bien_id', a.bien_id);
          if (req.agentId) dQ = dQ.eq('agent_id', req.agentId);
          const { data: d } = await dQ.maybeSingle();
          if (d) dossier_ab_id = d.id;
          else {
            dQ = supabase.from('dossiers_ab').select('dossier_id, id').eq('acquereur_id', a.acquereur_id).eq('bien_id', a.bien_id);
            if (req.agentId) dQ = dQ.eq('agent_id', req.agentId);
            const { data: d2 } = await dQ.maybeSingle();
            if (d2) dossier_ab_id = d2.id || d2.dossier_id;
          }
        }
        formatted.push({
          ...a,
          type_action: a.type_action ?? a.type,
          date_prevue: a.date_prevue ?? a.date_prevue_scheduled,
          statut: a.statut ?? a.status,
          acquereur,
          bien,
          job,
          dossier_ab_id,
        });
      }
      return res.json(formatted);
    } catch (err) {
      console.error('❌ [MVP2] GET actions:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /acquereurs — v_dossiers_ab ou fallback dossiers_ab
  router.get('/acquereurs', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      let q = supabase.from('v_dossiers_ab').select('*').order('intention_score', { ascending: false });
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
      return res.json(data || []);
    } catch (err) {
      console.error('❌ [MVP2] GET acquereurs:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /acquereurs/export — Export CSV acquéreurs
  router.get('/acquereurs/export', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      let q = supabase.from('v_dossiers_ab').select('*').order('intention_score', { ascending: false });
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
      const header = 'Nom,Email,Telephone,Score,Derniere_visite,Bien_adresse';
      const lines = rows.map((r) =>
        [
          escape(r.acquereur_nom),
          escape(r.acquereur_email),
          escape(r.acquereur_telephone),
          escape(r.intention_score),
          escape(r.derniere_visite_at),
          escape(r.bien_adresse),
        ].join(',')
      );
      const csv = [header, ...lines].join('\n');
      const date = new Date().toISOString().split('T')[0];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename=acquereurs-${date}.csv`);
      return res.send(csv);
    } catch (err) {
      console.error('❌ [MVP2] GET acquereurs/export:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /biens — Liste biens : nb_visites_30j (jobs) + top acquéreur (dossiers_ab)
  router.get('/biens', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      // 1. Biens de l'agent
      let bienQ = supabase.from('biens').select('*').order('created_at', { ascending: false });
      if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
      const { data: biens, error: bienErr } = await bienQ;
      if (bienErr) throw bienErr;
      if (!biens || biens.length === 0) return res.json([]);

      const bienIds = biens.map((b) => b.id);
      const since30j = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

      // 2. Requêtes parallèles : jobs (comptage visites 30j) + dossiers_ab (top acquéreur)
      let dossQ = supabase.from('v_dossiers_ab').select('bien_id, acquereur_nom, intention_score').in('bien_id', bienIds);
      if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);

      let jobsQ = supabase.from('jobs').select('bien_id').in('bien_id', bienIds).eq('status', 'DONE').gte('created_at', since30j);
      if (req.agentId) jobsQ = jobsQ.eq('agent_id', req.agentId);

      let [dossResult, jobsResult] = await Promise.all([dossQ, jobsQ]);

      if (dossResult.error) throw dossResult.error;
      if (jobsResult.error) throw jobsResult.error;

      // 3. Agréger par bien_id
      const byBien = {};

      // Top acquéreur (score max par bien)
      (dossResult.data || []).forEach((d) => {
        if (!byBien[d.bien_id]) byBien[d.bien_id] = { nb_visites_30j: 0, top: null };
        if (!byBien[d.bien_id].top || (d.intention_score ?? 0) > (byBien[d.bien_id].top.score ?? 0)) {
          byBien[d.bien_id].top = { nom: d.acquereur_nom, score: d.intention_score ?? 0 };
        }
      });

      // Comptage visites 30j (1 job = 1 visite réelle)
      (jobsResult.data || []).forEach((j) => {
        if (!byBien[j.bien_id]) byBien[j.bien_id] = { nb_visites_30j: 0, top: null };
        byBien[j.bien_id].nb_visites_30j++;
      });

      // 4. Enrichir chaque bien
      const result = biens.map((b) => ({
        ...b,
        nb_visites_30j: byBien[b.id]?.nb_visites_30j ?? 0,
        top_acquereur: byBien[b.id]?.top?.nom ?? null,
        top_acquereur_score: byBien[b.id]?.top?.score ?? null,
      }));

      return res.json(result);
    } catch (err) {
      console.error('❌ [MVP2] GET biens:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /bien/:id/diagnostic — Diagnostic IA (points forts/faibles agrégés, actions)
  router.get('/bien/:id/diagnostic', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });
    const bienId = req.params.id;
    try {
      let bienQ = supabase.from('biens').select('*').eq('id', bienId);
      if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
      const { data: bien, error: bErr } = await bienQ.single();
      if (bErr || !bien) return res.status(404).json({ error: 'Bien introuvable.' });

      let dossQ = supabase.from('dossiers_ab_enrichis').select('*').eq('bien_id', bienId);
      if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
      let { data: dossiers } = await dossQ;
      if (!dossiers && (await dossQ).error) {
        dossQ = supabase.from('dossiers_ab').select('*').eq('bien_id', bienId);
        if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
        const f = await dossQ;
        dossiers = f.data || [];
      }

      const pf = [];
      const pfa = [];
      const obj = [];
      for (const d of dossiers || []) {
        if (d.points_forts && Array.isArray(d.points_forts)) pf.push(...d.points_forts);
        if (d.points_faibles && Array.isArray(d.points_faibles)) pfa.push(...d.points_faibles);
        if (d.objections && Array.isArray(d.objections)) obj.push(...d.objections);
      }
      const nbVisites = (dossiers || []).length;

      const prompt = `Bien visité ${nbVisites} fois. Points forts récurrents : ${pf.join(', ') || 'aucun'}. Points faibles : ${pfa.join(', ') || 'aucun'}. Objections : ${obj.join(', ') || 'aucune'}.
Réponds en JSON strict avec les clés : probleme_principal (string), points_forts_agrees (array strings), points_faibles_agrees (array strings), actions_recommandees (array strings).
Pourquoi ne se vend pas ? Quelles actions concrètes ?`;

      const groqData = await callLLMChat(
        [{ role: 'user', content: prompt }],
        { temperature: 0.2, max_tokens: 800 }
      );
      const raw = groqData.choices?.[0]?.message?.content || '{}';
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      let diagnostic = { probleme_principal: '', points_forts_agrees: [], points_faibles_agrees: [], actions_recommandees: [] };
      if (jsonMatch) {
        try {
          diagnostic = JSON.parse(jsonMatch[0]);
          if (!Array.isArray(diagnostic.points_forts_agrees)) diagnostic.points_forts_agrees = [];
          if (!Array.isArray(diagnostic.points_faibles_agrees)) diagnostic.points_faibles_agrees = [];
          if (!Array.isArray(diagnostic.actions_recommandees)) diagnostic.actions_recommandees = [];
        } catch (_) {}
      }

      return res.json({ bien, dossiers: dossiers || [], diagnostic });
    } catch (err) {
      console.error('❌ [MVP2] GET bien diagnostic:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /bien/:id/cr-j7 — CR vendeur 7 derniers jours (Groq)
  router.get('/bien/:id/cr-j7', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });
    const bienId = req.params.id;
    try {
      let dossQ = supabase.from('dossiers_ab_enrichis').select('id').eq('bien_id', bienId);
      if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
      let { data: dossiers } = await dossQ;
      if (!dossiers && (await dossQ).error) {
        dossQ = supabase.from('dossiers_ab').select('dossier_id, id').eq('bien_id', bienId);
        if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
        const f = await dossQ;
        dossiers = f.data || [];
      }
      const dossierIds = (dossiers || []).map((d) => d.id || d.dossier_id).filter(Boolean);
      if (dossierIds.length === 0) {
        const { data: bien } = await supabase.from('biens').select('adresse').eq('id', bienId).single();
        return res.json({
          cr_vendeur: `Aucune activité enregistrée pour le bien ${bien?.adresse || bienId} sur les 7 derniers jours.`,
        });
      }

      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      const { data: events } = await supabase
        .from('timeline_events')
        .select('type, date, resultat, note')
        .in('dossier_ab_id', dossierIds)
        .gte('date', sevenDaysAgo.toISOString())
        .order('date', { ascending: true });

      const { data: bien } = await supabase.from('biens').select('adresse').eq('id', bienId).single();
      const adresse = bien?.adresse || bienId;
      const resumeTimeline = (events || []).map((e) => `${e.type} (${e.date}): ${e.resultat || ''} ${e.note || ''}`).join('\n');

      const prompt = `Activité bien ${adresse} sur 7 jours :\n${resumeTimeline || 'Aucune activité.'}\n\nRédige un compte-rendu professionnel vendeur : visites, retours, prochaines actions. Style direct et factuel.`;

      const groqData = await callLLMChat(
        [{ role: 'user', content: prompt }],
        { temperature: 0.3, max_tokens: 600 }
      );
      const cr_vendeur = groqData.choices?.[0]?.message?.content?.trim() || 'Aucun CR généré.';

      return res.json({ cr_vendeur });
    } catch (err) {
      console.error('❌ [MVP2] GET bien cr-j7:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /bien/:id — Bien + dossiers via dossiers_ab_enrichis
  router.get('/bien/:id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const bienId = req.params.id;
    try {
      let bienQ = supabase.from('biens').select('*').eq('id', bienId);
      let dossQ = supabase.from('dossiers_ab_enrichis').select('*').eq('bien_id', bienId);
      if (req.agentId) { bienQ = bienQ.eq('agent_id', req.agentId); dossQ = dossQ.eq('agent_id', req.agentId); }
      let dossiersResult = await dossQ;
      if (dossiersResult.error && /relation.*does not exist|42P01/i.test(dossiersResult.error.message || '')) {
        dossQ = supabase.from('dossiers_ab').select('*').eq('bien_id', bienId);
        if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
        dossiersResult = await dossQ;
      }
      const bienResult = await bienQ.single();
      if (bienResult.error) throw bienResult.error;
      if (!bienResult.data) return res.status(404).json({ error: 'Bien introuvable.' });
      return res.json({
        bien: bienResult.data,
        dossiers_ab: dossiersResult.data || [],
      });
    } catch (err) {
      console.error('❌ [MVP2] GET bien:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /dossier/:id — Dossier complet + timeline + actions_suggerees
  router.get('/dossier/:id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const dossierId = req.params.id;
    try {
      // Charger dossier enrichi (dossiers_ab_enrichis ou dossiers_ab / dossier_ab)
      let dQ = supabase.from('dossiers_ab_enrichis').select('*').eq('id', dossierId);
      if (req.agentId) dQ = dQ.eq('agent_id', req.agentId);
      let { data: dossier, error: dErr } = await dQ.single();
      if (dErr || !dossier) {
        dQ = supabase.from('dossiers_ab').select('*').eq('dossier_id', dossierId);
        if (req.agentId) dQ = dQ.eq('agent_id', req.agentId);
        const f = await dQ.single();
        dossier = f.data;
        dErr = f.error;
      }
      if (dErr || !dossier) {
        dQ = supabase.from('dossier_ab').select('*').eq('id', dossierId);
        if (req.agentId) dQ = dQ.eq('agent_id', req.agentId);
        const f = await dQ.single();
        dossier = f.data;
        dErr = f.error;
      }
      if (dErr || !dossier) return res.status(404).json({ error: 'Dossier introuvable.' });

      const dId = dossier.id || dossier.dossier_id;
      const { data: events = [] } = await supabase
        .from('timeline_events')
        .select('id, type, date, resultat, note, created_at')
        .eq('dossier_ab_id', dId)
        .order('date', { ascending: false });

      const derniereActivite = events[0]?.date || dossier.derniere_activite || dossier.derniere_visite_at;
      const joursDepuisActivite = derniereActivite ? Math.floor((Date.now() - new Date(derniereActivite)) / 86400000) : 99;
      const statut = (dossier.statut || '').toLowerCase();
      const objections = dossier.objections || [];

      const actions_suggerees = [];
      if (statut === 'nouveau' && joursDepuisActivite > 3) actions_suggerees.push('Relancer acquéreur');
      if (statut === 'chaud') actions_suggerees.push('Proposer contre-visite');
      if (objections && objections.length > 0) actions_suggerees.push('Traiter objections: ' + objections.join(', '));

      return res.json({
        dossier: { ...dossier, id: dId },
        timeline: events,
        actions_suggerees,
      });
    } catch (err) {
      console.error('❌ [MVP2] GET dossier:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // POST /dossier/:id/event — Ajouter un événement timeline
  router.post('/dossier/:id/event', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const dossierId = req.params.id;
    const val = validateGeneric({}, req.body || {});
    if (!val.ok) return res.status(400).json({ error: val.error });
    const { type, resultat, note } = val.data;
    try {
      let realId = dossierId;
      let useDossierAb = false;
      let dCheck = supabase.from('dossier_ab').select('id').eq('id', dossierId);
      if (req.agentId) dCheck = dCheck.eq('agent_id', req.agentId);
      let { data: d } = await dCheck.maybeSingle();
      if (d) {
        realId = d.id;
        useDossierAb = true;
      } else {
        dCheck = supabase.from('dossiers_ab').select('dossier_id, id').eq('dossier_id', dossierId);
        if (req.agentId) dCheck = dCheck.eq('agent_id', req.agentId);
        const f = await dCheck.maybeSingle();
        d = f.data;
        if (d) realId = d.dossier_id || d.id || dossierId;
      }
      if (!d) {
        dCheck = supabase.from('dossiers_ab_enrichis').select('id').eq('id', dossierId);
        if (req.agentId) dCheck = dCheck.eq('agent_id', req.agentId);
        const f = await dCheck.maybeSingle();
        if (f.data) realId = f.data.id;
      }
      const dVerify = supabase.from('dossier_ab').select('id').eq('id', realId);
      if (req.agentId) dVerify.eq('agent_id', req.agentId);
      const { data: v } = await dVerify.maybeSingle();
      useDossierAb = !!v;

      const { data: event, error: insErr } = await supabase
        .from('timeline_events')
        .insert({
          dossier_ab_id: realId,
          type,
          resultat: resultat || null,
          note: note || null,
          agent_id: req.agentId,
        })
        .select('id, type, date, resultat, note, created_at')
        .single();
      if (insErr) throw insErr;

      const t = useDossierAb ? 'dossier_ab' : 'dossiers_ab';
      if (['offre', 'perdu', 'clos'].includes(type)) {
        await supabase.from(t).update({ statut: type, updated_at: new Date().toISOString() }).eq('id', realId);
      }
      return res.status(201).json({ success: true, event });
    } catch (err) {
      console.error('❌ [MVP2] POST dossier event:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // PATCH /dossier/:id — Mettre à jour un dossier
  router.patch('/dossier/:id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const dossierId = req.params.id;
    const val = validateGeneric({}, req.body || {});
    if (!val.ok) return res.status(400).json({ error: val.error });
    const updates = val.data;
    try {
      for (const t of ['dossier_ab', 'dossiers_ab']) {
        let q = t === 'dossiers_ab'
          ? supabase.from(t).select('id, dossier_id').eq('dossier_id', dossierId)
          : supabase.from(t).select('id').eq('id', dossierId);
        if (req.agentId) q = q.eq('agent_id', req.agentId);
        const { data: d } = await q.maybeSingle();
        if (!d) continue;
        const idCol = d.id || d.dossier_id || dossierId;
        const payload = { updated_at: new Date().toISOString() };
        if (updates.intention_score != null) payload.intention_score = updates.intention_score;
        if (updates.statut != null) payload.statut = String(updates.statut).toLowerCase();
        if (updates.points_forts != null) payload.points_forts = updates.points_forts;
        if (updates.points_faibles != null) payload.points_faibles = updates.points_faibles;
        if (updates.objections != null) payload.objections = updates.objections;
        try {
          const { data: updated, error } = await supabase.from(t).update(payload).eq('id', idCol).select().single();
          if (!error) return res.json({ success: true, dossier: updated });
        } catch (upErr) {
          if (/relation.*does not exist|does not support/i.test(upErr.message || '')) continue;
          throw upErr;
        }
      }
      return res.status(404).json({ error: 'Dossier introuvable.' });
    } catch (err) {
      console.error('❌ [MVP2] PATCH dossier:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /dossier/:id/timeline — Timeline "suivi colis" du dossier acquéreur×bien
  router.get('/dossier/:id/timeline', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const dossierId = req.params.id;
    try {
      let dCheck = supabase.from('dossier_ab').select('id, acquereur_id, bien_id').eq('id', dossierId);
      if (req.agentId) dCheck = dCheck.eq('agent_id', req.agentId);
      let { data: dossier, error: dErr } = await dCheck.maybeSingle();
      if (dErr || !dossier) {
        dCheck = supabase.from('dossiers_ab').select('id, acquereur_id, bien_id').or(`id.eq.${dossierId},dossier_id.eq.${dossierId}`);
        if (req.agentId) dCheck = dCheck.eq('agent_id', req.agentId);
        const f = await dCheck.maybeSingle();
        dossier = f.data;
        dErr = f.error;
      }
      if (dErr || !dossier) return res.status(404).json({ error: 'Dossier introuvable.' });
      const dId = dossier.id || dossier.dossier_id || dossierId;
      const { data: events, error: eErr } = await supabase
        .from('timeline_events')
        .select('id, type, date, resultat, note, created_at')
        .eq('dossier_ab_id', dId)
        .order('date', { ascending: true });
      if (eErr) {
        if (eErr.code === '42P01' || /does not exist/i.test(eErr.message || '')) return res.json({ dossier_id: dId, events: [] });
        throw eErr;
      }
      return res.json({ dossier_id: dId, events: events || [] });
    } catch (err) {
      console.error('❌ [MVP2] GET dossier timeline:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /tags — Liste tous les tags disponibles (tags globaux, pas d'agent_id)
  router.get('/tags', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      const { data, error } = await supabase.from('tags').select('id, label, couleur').order('label');
      if (error) {
        if (error.code === '42P01' || /does not exist|relation.*not found/i.test(error.message || '')) {
          return res.json([]); // table tags inexistante (ADD_TAGS_SYSTEM.sql non exécuté)
        }
        throw error;
      }
      return res.json(data || []);
    } catch (err) {
      console.error('❌ [MVP2] GET tags:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /acquereur/:id/tags — Tags d'un acquéreur
  router.get('/acquereur/:id/tags', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const acqId = req.params.id;
    try {
      let acqCheck = supabase.from('acquereurs').select('id').eq('id', acqId);
      if (req.agentId) acqCheck = acqCheck.eq('agent_id', req.agentId);
      const { data: acqExists } = await acqCheck.single();
      if (!acqExists) return res.status(404).json({ error: 'Acquéreur introuvable.' });
      const { data, error } = await supabase.from('acquereur_tags').select('tag_id').eq('acquereur_id', acqId);
      if (error) {
        if (error.code === '42P01' || /does not exist|relation.*not found/i.test(error.message || '')) {
          return res.json([]);
        }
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
      return res.status(500).json({ error: err.message });
    }
  });

  // POST /acquereur/:id/tags — Ajoute un tag à un acquéreur
  router.post('/acquereur/:id/tags', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const acqId = req.params.id;
    const val = validate({}, req.body || {});
    if (!val.ok) return res.status(400).json({ error: val.error });
    const { tag_id } = val.data;
    try {
      let acqCheck = supabase.from('acquereurs').select('id').eq('id', acqId);
      if (req.agentId) acqCheck = acqCheck.eq('agent_id', req.agentId);
      const { data: acq, error: acqErr } = await acqCheck.single();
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
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /acquereur/:id/score-history — Évolution du score
  router.get('/acquereur/:id/score-history', async (req, res) => {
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
        if (error.code === '42P01' || /does not exist|relation.*not found/i.test(error.message || '')) {
          return res.json([]); // table acquereur_score_history inexistante
        }
        throw error;
      }
      const formatted = (data || []).map((r) => ({
        date: r.created_at,
        score: r.score,
        raison_changement: r.raison_changement,
      }));
      return res.json(formatted);
    } catch (err) {
      console.error('❌ [MVP2] GET score-history:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /acquereur/:id
  router.get('/acquereur/:id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const acqId = req.params.id;
    try {
      let acqQ = supabase.from('acquereurs').select('*').eq('id', acqId);
      let jobsQ = supabase.from('jobs').select('*').eq('acquereur_id', acqId).order('created_at', { ascending: false });
      let actsQ = supabase.from('actions_suivi').select('*').eq('acquereur_id', acqId).order('created_at', { ascending: false });
      if (req.agentId) { acqQ = acqQ.eq('agent_id', req.agentId); jobsQ = jobsQ.eq('agent_id', req.agentId); actsQ = actsQ.eq('agent_id', req.agentId); }
      const [acqResult, jobsResult, actionsResult] = await Promise.all([
        acqQ.single(),
        jobsQ,
        actsQ,
      ]);
      if (acqResult.error) throw acqResult.error;
      if (!acqResult.data) return res.status(404).json({ error: 'Acquéreur introuvable.' });
      return res.json({
        acquereur: acqResult.data,
        historique_visites: jobsResult.data || [],
        actions: actionsResult.data || [],
      });
    } catch (err) {
      console.error('❌ [MVP2] GET acquereur:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /stats — KPI dashboard agence
  router.get('/stats', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      const dateParam = req.query.date || new Date().toISOString().split('T')[0];
      const dateFin = new Date(dateParam + 'T23:59:59.999Z');

      let acqQ = supabase.from('acquereurs').select('id, intention_score');
      let biensQ = supabase.from('biens').select('*', { count: 'exact', head: true });
      let actQ = supabase.from('actions_suivi').select('id, statut, date_prevue');
      if (req.agentId) { acqQ = acqQ.eq('agent_id', req.agentId); biensQ = biensQ.eq('agent_id', req.agentId); actQ = actQ.eq('agent_id', req.agentId); }
      const [
        { data: acquereurs, error: acqErr },
        { count: nbBiens },
        { data: actionsAll, error: actErr },
      ] = await Promise.all([acqQ, biensQ, actQ]);

      if (acqErr) throw acqErr;
      if (actErr) throw actErr;

      const score = (a) => (a?.intention_score != null ? Number(a.intention_score) : null);
      let nbChauds = 0, nbTiedes = 0, nbFroids = 0;
      for (const a of acquereurs || []) {
        const s = score(a);
        if (s >= 8) nbChauds++;
        else if (s >= 5) nbTiedes++;
        else nbFroids++;
      }

      const statutCol = (x) => x.statut ?? x.status;
      const datePrevueCol = (x) => x.date_prevue ?? x.date_prevue_scheduled;
      const relancesDuJour = (actionsAll || []).filter((a) => {
        if (statutCol(a) !== 'a_faire' && statutCol(a) !== 'pending') return false;
        const dp = datePrevueCol(a);
        if (!dp) return true;
        return new Date(dp) <= dateFin;
      }).length;

      const actionsEnAttente = (actionsAll || []).filter((a) =>
        statutCol(a) === 'a_faire' || statutCol(a) === 'pending'
      ).length;

      return res.json({
        acquereurs: {
          total: (acquereurs || []).length,
          chauds: nbChauds,
          tiedes: nbTiedes,
          froids: nbFroids,
        },
        biens: { total: nbBiens ?? 0 },
        actions: {
          en_attente: actionsEnAttente,
          relances_du_jour: relancesDuJour,
        },
        date_reference: dateParam,
      });
    } catch (err) {
      console.error('❌ [MVP2] GET stats:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /api/mvp2/analytics — Analytics avancées
  router.get('/analytics', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      const today = new Date();

      const evolutionScores = [];
      const acquereursById = new Map();
      for (let i = 6; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        const dateStr = d.toISOString().split('T')[0];
        const dayStart = new Date(dateStr + 'T00:00:00.000Z');
        const dayEnd = new Date(dateStr + 'T23:59:59.999Z');

        let jobsDayQ = supabase.from('jobs').select('acquereur_id, structured_output').eq('status', 'DONE').not('acquereur_id', 'is', null).gte('created_at', dayStart.toISOString()).lte('created_at', dayEnd.toISOString());
        if (req.agentId) jobsDayQ = jobsDayQ.eq('agent_id', req.agentId);
        const { data: jobsDay } = await jobsDayQ;

        const countedAcq = new Set();
        let chauds = 0, tiedes = 0, froids = 0;
        for (const j of jobsDay || []) {
          if (countedAcq.has(j.acquereur_id)) continue;
          countedAcq.add(j.acquereur_id);
          const scoreFromJob = j.structured_output?.analyse_decision?.intention_score;
          let s;
          if (scoreFromJob != null) {
            s = Number(scoreFromJob);
          } else if (!acquereursById.has(j.acquereur_id)) {
            const { data: acq } = await supabase.from('acquereurs').select('intention_score').eq('id', j.acquereur_id).single();
            s = acq?.intention_score;
            acquereursById.set(j.acquereur_id, s);
          } else {
            s = acquereursById.get(j.acquereur_id);
          }
          if (s >= 8) chauds++;
          else if (s >= 5) tiedes++;
          else froids++;
        }
        evolutionScores.push({ date: dateStr, chauds, tiedes, froids });
      }

      let acqChaudsQ = supabase.from('acquereurs').select('id, nombre_visites').gte('intention_score', 8);
      if (req.agentId) acqChaudsQ = acqChaudsQ.eq('agent_id', req.agentId);
      const { data: acqChauds } = await acqChaudsQ;
      const totalChauds = (acqChauds || []).length;
      const convertis = (acqChauds || []).filter((a) => (a.nombre_visites || 0) >= 3).length;
      const tauxConversion = totalChauds > 0 ? Math.round((convertis / totalChauds) * 1000) / 1000 : 0;

      let allJobsQ = supabase.from('jobs').select('acquereur_id, created_at').eq('status', 'DONE').not('acquereur_id', 'is', null).order('created_at', { ascending: true });
      if (req.agentId) allJobsQ = allJobsQ.eq('agent_id', req.agentId);
      const { data: allJobs } = await allJobsQ;
      const byAcq = new Map();
      for (const j of allJobs || []) {
        if (!byAcq.has(j.acquereur_id)) byAcq.set(j.acquereur_id, []);
        byAcq.get(j.acquereur_id).push(new Date(j.created_at));
      }
      let totalGaps = 0;
      let nbGaps = 0;
      for (const [, dates] of byAcq) {
        if (dates.length < 2) continue;
        for (let i = 1; i < dates.length; i++) {
          totalGaps += (dates[i] - dates[i - 1]) / (24 * 60 * 60 * 1000);
          nbGaps++;
        }
      }
      const tempsMoyen = nbGaps > 0 ? Math.round((totalGaps / nbGaps) * 10) / 10 : 0;

      let jobsWithBienQ = supabase.from('jobs').select('bien_id').eq('status', 'DONE').not('bien_id', 'is', null);
      if (req.agentId) jobsWithBienQ = jobsWithBienQ.eq('agent_id', req.agentId);
      const { data: jobsWithBien } = await jobsWithBienQ;
      const countByBien = new Map();
      for (const j of jobsWithBien || []) {
        countByBien.set(j.bien_id, (countByBien.get(j.bien_id) || 0) + 1);
      }
      const bienIds = [...countByBien.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id]) => id);
      const topBiens = [];
      for (const bid of bienIds) {
        const { data: bien } = await supabase.from('biens').select('id, adresse').eq('id', bid).single();
        if (bien) topBiens.push({ bien_id: bien.id, adresse: bien.adresse, nb_visites: countByBien.get(bid) });
      }

      return res.json({
        evolution_scores: evolutionScores,
        taux_conversion: tauxConversion,
        temps_moyen_entre_visites: tempsMoyen,
        top_biens: topBiens,
      });
    } catch (err) {
      console.error('❌ [MVP2] GET analytics:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /api/mvp2/priorites — 5 actions prioritaires maintenant
  router.get('/priorites', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    try {
      const today = new Date();
      const todayStr = today.toISOString().split('T')[0];
      const priorites = [];
      const urgenceOrder = { critique: 0, haute: 1, moyenne: 2 };

      let acqP = supabase.from('acquereurs').select('id, nom, email, telephone, intention_score, nombre_visites, derniere_visite_id, prix_ideal, prix_max');
      let dossP = supabase.from('dossiers_ab').select('*');
      let actP = supabase.from('actions_suivi').select('*').eq('statut', 'a_faire');
      if (req.agentId) { acqP = acqP.eq('agent_id', req.agentId); dossP = dossP.eq('agent_id', req.agentId); actP = actP.eq('agent_id', req.agentId); }
      const [acqRes, dossRes, actRes, shRes] = await Promise.allSettled([
        acqP,
        dossP,
        actP,
        supabase.from('acquereur_score_history').select('acquereur_id, score, created_at').order('created_at', { ascending: false }),
      ]);
      const acquereurs = acqRes.status === 'fulfilled' ? acqRes.value.data || [] : [];
      const dossiers = dossRes.status === 'fulfilled' ? dossRes.value.data || [] : [];
      const actions = actRes.status === 'fulfilled' ? actRes.value.data || [] : [];
      const scoreHistory = shRes.status === 'fulfilled' && !shRes.value?.error ? (shRes.value?.data || []) : [];

      const acqsRaw = acquereurs || [];
      const dossiersMap = new Map((dossiers || []).map((d) => [d.acquereur_id, d]));
      const acqs = acqsRaw
        .filter((a) => a.derniere_visite_id)
        .map((a) => ({
          ...a,
          derniere_visite_at: dossiersMap.get(a.id)?.derniere_visite_at,
          acquereur_id: a.id,
          acquereur_nom: a.nom,
          acquereur_email: a.email,
        }));
      const acts = actions || [];
      const shMap = new Map();
      for (const r of scoreHistory || []) {
        if (!shMap.has(r.acquereur_id)) shMap.set(r.acquereur_id, []);
        shMap.get(r.acquereur_id).push(r);
      }

      for (const a of acts) {
        const dp = a.date_prevue || a.date_prevue_scheduled;
        if (dp && new Date(dp) < today && a.acquereur_id) {
          const acq = acqs.find((x) => x.acquereur_id === a.acquereur_id);
          priorites.push({
            type: 'action_retard',
            acquereur: acq ? { id: acq.acquereur_id, nom: acq.acquereur_nom, email: acq.acquereur_email, intention_score: acq.intention_score } : { id: a.acquereur_id },
            raison: `Action prévue le ${(dp || '').split('T')[0]}, en retard`,
            action_suggeree: a.argumentaire || 'Exécuter la relance prévue',
            urgence: 'haute',
            deadline: dp?.split('T')[0],
          });
        }
      }

      for (const acq of acqs) {
        if (!acq.intention_score || acq.intention_score < 8) continue;
        const lastVisit = acq.derniere_visite_at ? new Date(acq.derniere_visite_at) : null;
        const joursDepuis = lastVisit ? (today - lastVisit) / (24 * 60 * 60 * 1000) : 999;
        const nbVisites = acq.nombre_visites ?? 1;

        if (nbVisites === 1) {
          priorites.push({
            type: 'nouveau_prospect',
            acquereur: { id: acq.acquereur_id, nom: acq.acquereur_nom, email: acq.acquereur_email, intention_score: acq.intention_score },
            raison: `Nouveau prospect chaud (score ${acq.intention_score}), première visite`,
            action_suggeree: 'Appeler pour proposer 2e visite ou offre',
            urgence: 'haute',
          });
        } else if (joursDepuis >= 7 && !priorites.some((p) => p.acquereur?.id === acq.acquereur_id && p.type === 'action_retard')) {
          priorites.push({
            type: 'contact_urgent',
            acquereur: { id: acq.acquereur_id, nom: acq.acquereur_nom, email: acq.acquereur_email, intention_score: acq.intention_score },
            raison: `Acquéreur chaud (score ${acq.intention_score}), dernière visite il y a ${Math.floor(joursDepuis)} jours`,
            action_suggeree: 'Appeler pour proposer 2e visite',
            urgence: 'haute',
            deadline: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
          });
        }
      }

      for (const acq of acqs) {
        const hist = shMap.get(acq.acquereur_id) || [];
        if (hist.length < 2) continue;
        const lastScore = hist[0]?.score;
        const prevScore = hist[1]?.score;
        if (lastScore != null && prevScore != null && prevScore - lastScore >= 3) {
          priorites.push({
            type: 'risque_perte',
            acquereur: { id: acq.acquereur_id, nom: acq.acquereur_nom, email: acq.acquereur_email, intention_score: acq.intention_score },
            raison: `Score passé de ${prevScore} à ${lastScore} en quelques jours`,
            action_suggeree: 'Relancer avant qu\'il se refroidisse complètement',
            urgence: 'critique',
          });
        }
      }

      for (const acq of acqs) {
        const nbVisites = acq.nombre_visites ?? 0;
        if (nbVisites >= 3 && (acq.intention_score || 0) >= 7) {
          const prixMax = acq.prix_max ?? acq.prix_ideal;
          if (prixMax > 0 || acq.intention_score >= 8) {
            priorites.push({
              type: 'opportunite',
              acquereur: { id: acq.acquereur_id, nom: acq.acquereur_nom, email: acq.acquereur_email, intention_score: acq.intention_score },
              raison: `${nbVisites} visites, score ${acq.intention_score}, budget compatible`,
              action_suggeree: 'Proposer offre d\'achat',
              urgence: 'haute',
            });
          }
        }
      }

      priorites.sort((a, b) => (urgenceOrder[a.urgence] ?? 9) - (urgenceOrder[b.urgence] ?? 9));
      return res.json({ priorites: priorites.slice(0, 5) });
    } catch (err) {
      console.error('❌ [MVP2] GET priorites:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /api/mvp2/predictions/:acquereur_id — Prédiction probabilité achat
  router.get('/predictions/:acquereur_id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const acqId = req.params.acquereur_id;
    try {
      let acqQ = supabase.from('acquereurs').select('*').eq('id', acqId);
      let jobsQ = supabase.from('jobs').select('created_at, structured_output').eq('acquereur_id', acqId).eq('status', 'DONE').order('created_at', { ascending: false });
      if (req.agentId) { acqQ = acqQ.eq('agent_id', req.agentId); jobsQ = jobsQ.eq('agent_id', req.agentId); }
      const [{ data: acq }, { data: jobs }] = await Promise.all([acqQ.single(), jobsQ]);
      if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });

      const score = acq.intention_score ?? 5;
      const nbVisites = acq.nombre_visites ?? (jobs?.length || 0);
      const lastVisit = jobs?.[0]?.created_at ? new Date(jobs[0].created_at) : null;
      const joursDepuisVisite = lastVisit ? (Date.now() - lastVisit) / (24 * 60 * 60 * 1000) : 999;
      const prixIdeal = acq.prix_ideal ?? acq.prix_max;

      let proba = Math.max(0, Math.min(1, score / 10));
      if (nbVisites >= 3) proba += 0.2;
      if (prixIdeal && prixIdeal > 0) proba += 0.15;
      if (joursDepuisVisite < 5) proba += 0.1;
      if (joursDepuisVisite > 15) proba -= 0.2;
      proba = Math.max(0, Math.min(1, proba));

      const facteurs = [];
      facteurs.push({ facteur: `Score intention ${score}/10`, impact: `+${Math.round((score / 10) * 100)}%` });
      if (nbVisites >= 3) facteurs.push({ facteur: `${nbVisites} visites`, impact: '+20%' });
      if (prixIdeal) facteurs.push({ facteur: 'Budget défini (prix_ideal)', impact: '+15%' });
      if (joursDepuisVisite < 5) facteurs.push({ facteur: 'Dernière visite < 5 jours', impact: '+10%' });
      if (joursDepuisVisite > 15) facteurs.push({ facteur: 'Dernière visite > 15 jours', impact: '-20%' });

      let delaiJours = 30;
      if (score >= 9 && nbVisites >= 3) delaiJours = 7;
      else if (score >= 8 && nbVisites >= 2) delaiJours = 14;
      else if (score >= 7) delaiJours = 21;

      const confiance = proba >= 0.8 ? 'haute' : proba >= 0.5 ? 'moyenne' : 'faible';
      const recommendation =
        proba >= 0.8
          ? 'Très fort potentiel d\'achat. Proposer offre cette semaine.'
          : proba >= 0.5
            ? 'Potentiel correct. Maintenir le contact et proposer biens adaptés.'
            : 'À réchauffer. Relancer avec une proposition ciblée.';

      return res.json({
        acquereur_id: acqId,
        probabilite_achat: Math.round(proba * 100) / 100,
        delai_estime_jours: delaiJours,
        confiance,
        facteurs,
        recommendation,
      });
    } catch (err) {
      console.error('❌ [MVP2] GET predictions:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // GET /api/mvp2/recommendations/:acquereur_id — Biens recommandés pour cet acquéreur
  router.get('/recommendations/:acquereur_id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const acqId = req.params.acquereur_id;
    try {
      let acqQ = supabase.from('acquereurs').select('prix_ideal, prix_max').eq('id', acqId);
      let jobsQ = supabase.from('jobs').select('bien_id').eq('acquereur_id', acqId).eq('status', 'DONE');
      let biensQ = supabase.from('biens').select('id, adresse');
      if (req.agentId) { acqQ = acqQ.eq('agent_id', req.agentId); jobsQ = jobsQ.eq('agent_id', req.agentId); biensQ = biensQ.eq('agent_id', req.agentId); }
      const [{ data: acq }, { data: jobs }, { data: allBiens }] = await Promise.all([acqQ.single(), jobsQ, biensQ]);
      if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });

      const budget = acq.prix_max ?? acq.prix_ideal ?? 0;
      const biensVisites = (jobs || []).map((j) => j.bien_id).filter(Boolean);
      const adressesVisitees = [];
      for (const bid of biensVisites) {
        const { data: b } = await supabase.from('biens').select('adresse').eq('id', bid).single();
        if (b?.adresse) adressesVisitees.push(b.adresse);
      }
      const arrondVisites = adressesVisitees.map((a) => a.match(/\b(75\d{3}|750\d{2})\b/)?.[0]).filter(Boolean);

      const recommendations = [];
      for (const bien of allBiens || []) {
        if (biensVisites.includes(bien.id)) continue;
        let scoreMatch = 0.2;
        const raisons = [];
        const arrBien = bien.adresse?.match(/\b(75\d{3}|750\d{2})\b/)?.[0];
        if (arrBien && arrondVisites.length > 0) {
          if (arrondVisites.includes(arrBien)) {
            scoreMatch += 0.5;
            raisons.push(`Localisation proche des biens déjà visités (${arrBien})`);
          } else {
            scoreMatch += 0.15;
            raisons.push(`Même zone géographique (Paris)`);
          }
        }
        if (budget > 0) {
          scoreMatch += 0.2;
          raisons.push(`Budget acquéreur défini (${budget.toLocaleString()}€) — à valider avec prix bien`);
        }
        if (raisons.length === 0) raisons.push('Bien disponible dans le parc');
        recommendations.push({
          bien: { id: bien.id, adresse: bien.adresse },
          score_match: Math.round(Math.min(1, scoreMatch) * 100) / 100,
          raisons,
          action: scoreMatch >= 0.7 ? 'Proposer visite cette semaine' : 'À évaluer',
        });
      }
      recommendations.sort((a, b) => b.score_match - a.score_match);
      return res.json({ acquereur_id: acqId, recommendations: recommendations.slice(0, 3) });
    } catch (err) {
      console.error('❌ [MVP2] GET recommendations:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // PATCH /api/mvp2/action/:id
  router.patch('/action/:id', async (req, res) => {
    if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
    const actionId = req.params.id;
    const sendSms = req.query.send_sms === 'true' || req.query.send_sms === '1';
    const body = req.body || {};
    const val = validate(patchActionSchema, body);
    if (!val.ok) return res.status(400).json({ error: val.error });
    const { statut, date_prevue, resultat, note } = val.data;
    const updateData = {};
    if (statut) updateData.statut = statut;
    if (date_prevue !== undefined) updateData.date_prevue = date_prevue || null;
    if (!Object.keys(updateData).length) {
      return res.status(400).json({ error: 'Aucune modification (statut ou date_prevue requis).' });
    }
    try {
      let updateQuery = supabase.from('actions_suivi').update(updateData).eq('id', actionId);
      if (req.agentId) updateQuery = updateQuery.eq('agent_id', req.agentId);
      const { data, error } = await updateQuery.select().single();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Action introuvable ou accès refusé.' });

      if (statut === 'fait' && data.acquereur_id && data.bien_id) {
        try {
          // Déduire type_event depuis type_action
          const typeActionMap = { relance: 'relance', email: 'relance', appel: 'relance', sms: 'relance', contre_visite: 'contre_visite', offre: 'offre', negociation: 'contre_offre' };
          const typeEvent = typeActionMap[data.type_action] || 'autre';
          const resultatLabels = { interesse: 'Intéressé', hesite: 'Hésite', pas_interesse: 'Pas intéressé', pas_reponse: 'Pas de réponse' };
          await supabase.from('timeline_events').insert({
            acquereur_id: data.acquereur_id,
            bien_id: data.bien_id,
            type_event: typeEvent,
            source: 'action',
            contenu: data.argumentaire?.trim() || note?.trim() || null,
            date_event: new Date().toISOString(),
            resultat: resultat ? resultatLabels[resultat] || resultat : null,
            note: note?.trim() || null,
            action_id: actionId,
            agent_id: req.agentId,
          });
          console.log('📋 [TIMELINE] Événement', typeEvent, 'créé depuis action');
        } catch (te) {
          if (!/relation.*does not exist|42P01/i.test(te.message || '')) console.warn('[TIMELINE]', te.message);
        }
      }

      let nouvelleAction = null;
      if (statut === 'fait' && data.acquereur_id) {
        const dateJ7 = new Date();
        dateJ7.setDate(dateJ7.getDate() + 7);
        const { data: acq } = await supabase.from('acquereurs').select('intention_score').eq('id', data.acquereur_id).single();
        const priorite = calculatePriorite(acq?.intention_score);
        const typeAction = data.type_action || data.type || 'relance';
        const { data: newAction, error: insertErr } = await supabase
          .from('actions_suivi')
          .insert({
            acquereur_id: data.acquereur_id,
            bien_id: data.bien_id || null,
            job_id: null,
            type: typeAction,
            type_action: typeAction,
            delai: 'J+7',
            date_prevue: dateJ7.toISOString(),
            statut: 'a_faire',
            priorite: priorite || 'normale',
            argumentaire: data.argumentaire || 'Relance J+7 après action précédente',
            objet_email_suggere: data.objet_email_suggere || '',
          })
          .select()
          .single();
        if (!insertErr && newAction) {
          nouvelleAction = newAction;
          console.log('✅ [AUTO-RELANCE] Créée J+7:', newAction.id, 'pour acquéreur', data.acquereur_id);
        }
      }

      if (sendSms && data.priorite === 'haute' && (data.type === 'relance' || data.type_action === 'relance') && data.acquereur_id) {
        try {
          const { data: acq } = await supabase.from('acquereurs').select('nom, telephone').eq('id', data.acquereur_id).single();
          let bienAdresse = null;
          if (data.bien_id) {
            const { data: bien } = await supabase.from('biens').select('adresse').eq('id', data.bien_id).single();
            bienAdresse = bien?.adresse;
          }
          if (acq?.telephone) {
            const { sendRelanceSMS } = require('./services/sms');
            const sent = await sendRelanceSMS(acq.telephone, acq.nom, bienAdresse);
            if (sent) console.log('[SMS] Relance envoyée à', acq.telephone);
          }
        } catch (smsErr) {
          console.warn('[SMS] Envoi non bloquant:', smsErr.message);
        }
      }

      return res.json({
        success: true,
        action: data,
        ...(nouvelleAction && { nouvelle_action: nouvelleAction }),
      });
    } catch (err) {
      console.error('❌ [MVP2] PATCH action:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  return router;
};
