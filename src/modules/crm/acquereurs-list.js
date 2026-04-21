/**
 * routes/acquereurs-list.js
 * GET /api/mvp2/acquereurs — liste paginée avec enrichissement
 * Extrait depuis acquereurs.js
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { deriveStatutFromScore } = require('../scoring/score');

router.get('/api/mvp2/acquereurs', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    const paginated = req.query.page !== undefined;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
    const offset = (page - 1) * limit;

    let q = supabase.from('acquereurs')
      .select('*', paginated ? { count: 'exact' } : undefined)
      .order('intention_score', { ascending: false });
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    if (paginated) q = q.range(offset, offset + limit - 1);
    let { data, error, count: total } = await q;
    if (error && /relation.*does not exist|42P01/i.test(error.message || '')) {
      q = supabase.from('dossiers_ab')
        .select('*', paginated ? { count: 'exact' } : undefined)
        .order('intention_score', { ascending: false });
      if (req.agentId) q = q.eq('agent_id', req.agentId);
      if (paginated) q = q.range(offset, offset + limit - 1);
      const fallback = await q;
      data = fallback.data;
      error = fallback.error;
      total = fallback.count;
    }
    if (error) throw error;

    // Enrichir avec nom/email depuis v_dossiers_ab
    const hasNullNames = (data || []).some(a => !a.nom && !a.email);
    if (hasNullNames) {
      let vq = supabase.from('v_dossiers_ab').select('acquereur_id, acquereur_nom, acquereur_email, acquereur_telephone, bien_adresse, dossier_id').order('intention_score', { ascending: false });
      if (req.agentId) vq = vq.eq('agent_id', req.agentId);
      const { data: vData } = await vq;
      if (vData && vData.length > 0) {
        const vMap = {};
        vData.forEach(v => { if (v.acquereur_id) vMap[v.acquereur_id] = v; });
        data = (data || []).map(a => {
          const v = vMap[a.id];
          if (!v) return a;
          return { ...a, nom: a.nom || v.acquereur_nom || null, email: a.email || v.acquereur_email || null, telephone: a.telephone || v.acquereur_telephone || null, bien_adresse: a.bien_adresse || v.bien_adresse || null, dossier_id: a.dossier_id || v.dossier_id || null };
        });
      }
    }

    // Enrichir avec nombre de jobs
    const acqIds = (data || []).map(a => a.id).filter(Boolean);
    if (acqIds.length > 0) {
      let jobsQ = supabase.from('jobs').select('acquereur_id').in('acquereur_id', acqIds).not('acquereur_id', 'is', null);
      if (req.agentId) jobsQ = jobsQ.eq('agent_id', req.agentId);
      const { data: jobsData } = await jobsQ;
      const jobsCount = {};
      (jobsData || []).forEach(j => { jobsCount[j.acquereur_id] = (jobsCount[j.acquereur_id] || 0) + 1; });
      data = (data || []).map(a => ({ ...a, nombre_visites: jobsCount[a.id] ?? a.nombre_visites ?? 0 }));
    }

    // Enrichir bien_adresse depuis dossiers_ab → biens
    const missingBien = (data || []).filter(a => !a.bien_adresse);
    if (missingBien.length > 0) {
      try {
        const missingIds = missingBien.map(a => a.id).filter(Boolean);
        if (missingIds.length > 0) {
          let dossQ2 = supabase.from('dossiers_ab').select('acquereur_id, bien_id').in('acquereur_id', missingIds).order('updated_at', { ascending: false });
          if (req.agentId) dossQ2 = dossQ2.eq('agent_id', req.agentId);
          const { data: dossiers } = await dossQ2;
          if (dossiers && dossiers.length > 0) {
            const acqBienMap = {};
            const bienIdsNeeded = new Set();
            dossiers.forEach(d => { if (!acqBienMap[d.acquereur_id] && d.bien_id) { acqBienMap[d.acquereur_id] = d.bien_id; bienIdsNeeded.add(d.bien_id); } });
            if (bienIdsNeeded.size > 0) {
              const { data: biens } = await supabase.from('biens').select('id, adresse').in('id', [...bienIdsNeeded]);
              const bienAdresseMap = {};
              (biens || []).forEach(b => { bienAdresseMap[b.id] = b.adresse; });
              data = (data || []).map(a => {
                if (a.bien_adresse && a.bien_id) return a;
                const bId = acqBienMap[a.id];
                return { ...a, bien_id: a.bien_id || bId || null, bien_adresse: a.bien_adresse || (bId ? bienAdresseMap[bId] || null : null) };
              });
            }
          }
        }
      } catch (bienEnrichErr) {
        console.warn('[acquereurs] Enrichissement bien_adresse non bloquant:', bienEnrichErr.message);
      }
    }

    // Enrichir statut_calcule
    const acqIdsForScore = (data || []).map(a => a.id).filter(Boolean);
    if (acqIdsForScore.length > 0) {
      try {
        let scoreQ = supabase.from('dossiers_ab').select('acquereur_id, intention_score').in('acquereur_id', acqIdsForScore).not('intention_score', 'is', null);
        if (req.agentId) scoreQ = scoreQ.eq('agent_id', req.agentId);
        const { data: scoreRows } = await scoreQ;
        if (scoreRows && scoreRows.length > 0) {
          const maxScoreMap = {};
          scoreRows.forEach(r => { const prev = maxScoreMap[r.acquereur_id]; if (prev == null || r.intention_score > prev) maxScoreMap[r.acquereur_id] = r.intention_score; });
          data = (data || []).map(a => ({ ...a, statut_calcule: deriveStatutFromScore(maxScoreMap[a.id] ?? a.intention_score ?? null) }));
        } else {
          data = (data || []).map(a => ({ ...a, statut_calcule: deriveStatutFromScore(a.intention_score) }));
        }
      } catch (scoreErr) {
        console.warn('[acquereurs] Calcul statut_calcule non bloquant:', scoreErr.message);
        data = (data || []).map(a => ({ ...a, statut_calcule: deriveStatutFromScore(a.intention_score) }));
      }
    }

    if (paginated) {
      const pageData = data || [];
      return res.json({ data: pageData, total: total || 0, page, limit, hasMore: offset + pageData.length < (total || 0) });
    }
    return res.json(data || []);
  } catch (err) {
    console.error('❌ [MVP2] GET acquereurs:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

module.exports = router;
