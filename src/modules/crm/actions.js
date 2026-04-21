/**
 * routes/actions.js
 * Routes Actions de suivi (relances)
 * Extraites depuis server.js — étape 4/6
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { calculatePriorite, getAdjustedScore } = require('../scoring/score');
const { patchActionSchema, validate } = require('../../../validation/mvp2-schemas');

// Helper temporaire (duplication — sera extrait à l'étape 6)
function isValidUUID(s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s); }

// GET /api/mvp2/actions/count — actions en retard (dues aujourd'hui ou avant)
router.get('/api/mvp2/actions/count', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    const today = new Date().toISOString().split('T')[0];
    let q = supabase
      .from('actions_suivi')
      .select('id', { count: 'exact', head: true })
      .eq('statut', 'a_faire')
      .lte('date_prevue', today);
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    const { count, error } = await q;
    if (error) throw error;
    return res.json({ count: count || 0 });
  } catch (err) {
    console.error('❌ [MVP2] GET actions/count:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/actions?date=YYYY-MM-DD
router.get('/api/mvp2/actions', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const dateFin = new Date(dateParam + 'T23:59:59.999Z');

    let query = supabase.from('actions_suivi').select('*');
    if (req.agentId) query = query.eq('agent_id', req.agentId);
    if (req.query.acquereur_id) query = query.eq('acquereur_id', req.query.acquereur_id);
    let { data: rawActions, error } = await query;

    // Fallback si la vue actions_suivi n'existe pas
    if (error && /relation.*does not exist|42P01/i.test(error.message || '')) {
      query = supabase.from('actions').select('*');
      if (req.agentId) query = query.eq('agent_id', req.agentId);
      const fallback = await query;
      rawActions = fallback.data;
      error = fallback.error;
    }
    if (error) throw error;

    const includeDone = req.query.include_done === '1' || req.query.include_done === 'true';
    const statutCol = (a) => a.statut ?? a.status;
    const datePrevueCol = (a) => a.date_prevue ?? a.date_prevue_scheduled;
    const actions = (rawActions || []).filter((a) => {
      const s = statutCol(a);
      // Inclure les actions traitées si demandé
      if (includeDone && s && s !== 'a_faire' && s !== 'pending') return true;
      // Exclure les actions non-a_faire quand include_done n'est pas demandé
      if (s && s !== 'a_faire' && s !== 'pending') return false;
      // Inclure toutes les actions a_faire (y compris futures — ce sont les tâches à venir)
      return true;
    }).sort((a, b) => {
      const da = datePrevueCol(a) ? new Date(datePrevueCol(a)) : new Date(0);
      const db = datePrevueCol(b) ? new Date(datePrevueCol(b)) : new Date(0);
      return da - db;
    });

    // Batch lookups — 4 requêtes parallèles au lieu de N×4
    const acqIds  = [...new Set(actions.map(a => a.acquereur_id).filter(Boolean))];
    const bienIds = [...new Set(actions.map(a => a.bien_id).filter(Boolean))];
    const jobIds  = [...new Set(actions.map(a => a.job_id).filter(Boolean))];

    const [acqRes, bienRes, jobRes, dossRes] = await Promise.all([
      acqIds.length  ? supabase.from('acquereurs').select('id, nom, email, telephone, intention_score').in('id', acqIds) : { data: [] },
      bienIds.length ? supabase.from('biens').select('id, adresse').in('id', bienIds) : { data: [] },
      jobIds.length  ? supabase.from('jobs').select('id, output_vendor, created_at').in('id', jobIds) : { data: [] },
      bienIds.length && acqIds.length ? supabase.from('dossiers_ab').select('id, dossier_id, acquereur_id, bien_id, intention_score, statut, date_derniere_visite').in('acquereur_id', acqIds).in('bien_id', bienIds) : { data: [] },
    ]);

    const acqMap  = Object.fromEntries((acqRes.data  || []).map(x => [x.id, x]));
    const bienMap = Object.fromEntries((bienRes.data || []).map(x => [x.id, x]));
    const jobMap  = Object.fromEntries((jobRes.data  || []).map(x => [x.id, x]));
    const dossMap = {};
    (dossRes.data || []).forEach(d => { dossMap[`${d.acquereur_id}_${d.bien_id}`] = d; });

    const formatted = actions.map(a => {
      const doss = dossMap[`${a.acquereur_id}_${a.bien_id}`] || {};
      const adj = getAdjustedScore({ score_brut: doss.intention_score ?? acqMap[a.acquereur_id]?.intention_score, statut: doss.statut, derniere_activite: doss.date_derniere_visite || a.date_prevue });
      return {
        ...a,
        type_action: a.type_action ?? a.type,
        date_prevue: a.date_prevue ?? a.date_prevue_scheduled,
        statut: a.statut ?? a.status,
        note: a.note || a.argumentaire || '',
        acquereur: acqMap[a.acquereur_id] || {},
        bien: bienMap[a.bien_id] || {},
        job: jobMap[a.job_id] || {},
        dossier_ab_id: doss.id || doss.dossier_id || null,
        score_ajuste: adj.score_ajuste,
        jours_inactif: adj.jours_inactif,
        degradation: adj.degradation,
      };
    }).sort((a, b) => (b.score_ajuste || 0) - (a.score_ajuste || 0));
    return res.json(formatted);
  } catch (err) {
    console.error('❌ [MVP2] GET actions:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// GET /api/mvp2/actions/export — Export CSV actions
router.get('/api/mvp2/actions/export', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    let q = supabase.from('actions_suivi')
      .select('type_action, date_prevue, statut, resultat, note, acquereur_id, created_at')
      .eq('agent_id', req.agentId)
      .order('date_prevue', { ascending: true });
    const { data, error } = await q;
    if (error) throw error;
    const rows = data || [];
    const BOM = '\uFEFF';
    const header = 'Date prévue,Type,Statut,Résultat,Note,Créé le\n';
    const lines = rows.map(r => [
      r.date_prevue || '',
      r.type_action || '',
      r.statut || '',
      r.resultat || '',
      (r.note || '').replace(/,/g, ';').replace(/\n/g, ' '),
      r.created_at ? new Date(r.created_at).toLocaleDateString('fr-FR') : '',
    ].map(v => '"' + String(v).replace(/"/g, '""') + '"').join(','));
    const csv = BOM + header + lines.join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="actions_' + new Date().toISOString().slice(0,10) + '.csv"');
    return res.send(csv);
  } catch (err) {
    console.error('❌ [MVP2] GET actions/export:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// POST /api/mvp2/action — Créer une nouvelle action de relance
router.post('/api/mvp2/action', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const { acquereur_id, dossier_ab_id, type_action, date_prevue, note } = req.body || {};
  if (!acquereur_id || !type_action) {
    return res.status(400).json({ error: 'acquereur_id et type_action sont requis.' });
  }
  if (!isValidUUID(acquereur_id)) return res.status(400).json({ error: 'acquereur_id invalide.' });
  if (dossier_ab_id && !isValidUUID(dossier_ab_id)) return res.status(400).json({ error: 'dossier_ab_id invalide.' });
  const insert = {
    acquereur_id,
    type: String(type_action).slice(0, 50),
    type_action: String(type_action).slice(0, 50),
    statut: 'a_faire',
    agent_id: req.agentId,
  };
  if (dossier_ab_id) insert.dossier_ab_id = dossier_ab_id;
  if (date_prevue) insert.date_prevue = date_prevue;
  if (note) insert.note = String(note).slice(0, 500);
  try {
    const { data, error } = await supabase.from('actions_suivi').insert(insert).select().single();
    if (error) throw error;
    return res.status(201).json(data);
  } catch (err) {
    console.error('❌ [MVP2] POST action:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// PATCH /api/mvp2/action/:id
router.patch('/api/mvp2/action/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const actionId = req.params.id;
  const sendSms = req.query.send_sms === 'true' || req.query.send_sms === '1';
  const body = req.body || {};
  const val = validate(patchActionSchema, body);
  if (!val.ok) return res.status(400).json({ error: val.error });
  const { statut, date_prevue, resultat, note } = val.data;
  const updateData = { updated_at: new Date().toISOString() };
  if (statut) updateData.statut = statut;
  if (date_prevue !== undefined) updateData.date_prevue = date_prevue || null;
  if (Object.keys(updateData).length <= 1) {
    return res.status(400).json({ error: 'Aucune modification (statut ou date_prevue requis).' });
  }
  try {
    let updateQuery = supabase.from('actions_suivi').update(updateData).eq('id', actionId);
    if (req.agentId) updateQuery = updateQuery.eq('agent_id', req.agentId);
    const { data, error } = await updateQuery.select().single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Action introuvable ou accès refusé.' });

    // Timeline : quand statut=fait + (resultat ou note), créer événement relance
    if (statut === 'fait' && data.acquereur_id && data.bien_id && (resultat || note)) {
      try {
        const { data: dossier } = await supabase
          .from('dossiers_ab')
          .select('id')
          .eq('acquereur_id', data.acquereur_id)
          .eq('bien_id', data.bien_id)
          .maybeSingle();
        if (dossier?.id) {
          const resultatLabels = { interesse: 'Intéressé', hesite: 'Hésite', pas_interesse: 'Pas intéressé', pas_reponse: 'Pas de réponse' };
          const { error: errTlIns } = await supabase.from('timeline_events').insert({
            dossier_ab_id: dossier.id,
            type: 'relance', type_event: 'relance',
            resultat: resultat ? resultatLabels[resultat] || resultat : null,
            note: note?.trim() || null,
            action_id: actionId,
            agent_id: req.agentId,
          });
          if (errTlIns) console.error('[ACTIONS] ✗ insert timeline relance:', errTlIns.message);
          console.log('📋 [TIMELINE] Événement relance créé');
        }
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
        console.log('✅ [AUTO-RELANCE] Créée J+7 pour acquéreur');
      }
    }

    // SMS relance (si ?send_sms=true, priorité haute, type relance)
    if (sendSms && data.priorite === 'haute' && (data.type === 'relance' || data.type_action === 'relance') && data.acquereur_id) {
      try {
        const { data: acq } = await supabase.from('acquereurs').select('nom, telephone').eq('id', data.acquereur_id).single();
        let bienAdresse = null;
        if (data.bien_id) {
          const { data: bien } = await supabase.from('biens').select('adresse').eq('id', data.bien_id).single();
          bienAdresse = bien?.adresse;
        }
        if (acq?.telephone) {
          const { sendRelanceSMS } = require('../../../services/sms');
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
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

// DELETE /api/mvp2/action/:id — Supprimer une action
router.delete('/api/mvp2/action/:id', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const actionId = req.params.id;
  if (!isValidUUID(actionId)) return res.status(400).json({ error: 'ID invalide' });
  try {
    let q = supabase.from('actions_suivi').delete().eq('id', actionId);
    if (req.agentId) q = q.eq('agent_id', req.agentId);
    const { error } = await q;
    if (error) return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
    return res.json({ ok: true });
  } catch (err) {
    console.error('❌ [MVP2] DELETE action/:id:', err);
    return res.status(500).json({ error: 'Erreur interne. Contactez le support.' });
  }
});

module.exports = router;
