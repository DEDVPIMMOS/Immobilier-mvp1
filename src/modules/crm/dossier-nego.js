/**
 * dossier-nego.js — Suivi de négociation (offre, contre-offre, accord, refus)
 * POST /api/mvp2/dossier/:id/nego — Enregistrer une étape
 * GET  /api/mvp2/dossier/:id/nego — Historique formaté
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');

const VALID_TYPES = ['offre', 'contre_offre_vendeur', 'contre_offre_acquereur', 'accord', 'refus'];

const SCORE_MAP = {
  offre: 8,
  contre_offre_vendeur: 8,
  contre_offre_acquereur: 8,
  accord: 10,
  refus: 3,
};

// POST /api/mvp2/dossier/:id/nego
router.post('/api/mvp2/dossier/:id/nego', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide.' });

  const { type, montant, note, deadline } = req.body || {};
  if (!type || !VALID_TYPES.includes(type)) return res.status(400).json({ error: 'type invalide. Valeurs : ' + VALID_TYPES.join(', ') });
  if (montant != null && (typeof montant !== 'number' || montant <= 0)) return res.status(400).json({ error: 'montant invalide.' });

  try {
    // Charger le dossier
    let dossQ = supabase.from('dossiers_ab').select('*').eq('id', dossierId);
    if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
    const { data: dossier, error: dErr } = await dossQ.maybeSingle();
    if (dErr || !dossier) return res.status(404).json({ error: 'Dossier introuvable.' });

    // Charger le prix du bien (pour prix_initial)
    let prixBien = null;
    if (dossier.bien_id) {
      let bienQ = supabase.from('biens').select('prix').eq('id', dossier.bien_id);
      if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
      const { data: bien } = await bienQ.maybeSingle();
      prixBien = bien?.prix || null;
    }

    // Construire la mise à jour (fallback gracieux si colonnes nego_ absentes)
    const offres = Array.isArray(dossier.nego_offres) ? [...dossier.nego_offres] : [];
    offres.push({ type, montant: montant || null, date: new Date().toISOString(), note: note || null });

    const prixInitial = dossier.nego_prix_initial || prixBien || null;

    // Calculer écart : |dernière offre acquéreur - dernière offre vendeur|
    const derniereAcq = [...offres].reverse().find(o => o.type === 'offre' || o.type === 'contre_offre_acquereur');
    const derniereVend = [...offres].reverse().find(o => o.type === 'contre_offre_vendeur');
    let ecart = null;
    if (derniereAcq?.montant && (derniereVend?.montant || prixInitial)) {
      ecart = Math.abs((derniereVend?.montant || prixInitial) - derniereAcq.montant);
    }

    const updates = { nego_statut: type };
    // Graceful : only set columns that might exist
    try {
      updates.nego_offres = offres;
      updates.nego_ecart = ecart;
      if (!dossier.nego_prix_initial && prixInitial) updates.nego_prix_initial = prixInitial;
      if (deadline) updates.nego_deadline = new Date(deadline).toISOString();
    } catch (_) {}

    // Score update
    const newScore = SCORE_MAP[type] || dossier.intention_score;
    updates.intention_score = Math.max(dossier.intention_score || 0, newScore);
    updates.statut = type === 'accord' ? 'compromis' : type === 'refus' ? 'perdu' : 'offre';

    let mainUpd = supabase.from('dossiers_ab').update(updates).eq('id', dossierId);
    if (req.agentId) mainUpd = mainUpd.eq('agent_id', req.agentId);
    const { data: updated, error: uErr } = await mainUpd.select().maybeSingle();

    // Fallback si colonnes nego_ n'existent pas (erreur colonne)
    if (uErr && uErr.message && uErr.message.includes('column')) {
      console.warn('[NEGO] Colonnes nego_ absentes, fallback minimal');
      let fbUpd = supabase.from('dossiers_ab').update({
        intention_score: updates.intention_score, statut: updates.statut,
      }).eq('id', dossierId);
      if (req.agentId) fbUpd = fbUpd.eq('agent_id', req.agentId);
      await fbUpd;
    } else if (uErr) {
      throw uErr;
    }

    // Update acquéreur score
    if (dossier.acquereur_id) {
      let acqUpd = supabase.from('acquereurs').update({
        intention_score: updates.intention_score, statut_suivi: updates.statut,
      }).eq('id', dossier.acquereur_id);
      if (req.agentId) acqUpd = acqUpd.eq('agent_id', req.agentId);
      await acqUpd;
    }

    // Timeline event
    const eventNote = montant ? `${type} : ${montant.toLocaleString()}€${note ? ' — ' + note : ''}` : `${type}${note ? ' — ' + note : ''}`;
    const { error: tlErr } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossierId, acquereur_id: dossier.acquereur_id, bien_id: dossier.bien_id,
      type: type, type_event: type, date_event: new Date().toISOString(), note: eventNote,
      agent_id: req.agentId, source: 'agent',
    });
    if (tlErr) console.error('[NEGO] ✗ Timeline event fail:', tlErr.message);

    return res.json({
      success: true,
      dossier: updated || { ...dossier, ...updates },
      nego: { prix_initial: prixInitial, offres, ecart_restant: ecart, statut: type },
    });
  } catch (err) {
    console.error('[NEGO] POST erreur:', err.message);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// GET /api/mvp2/dossier/:id/nego
router.get('/api/mvp2/dossier/:id/nego', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const dossierId = req.params.id;
  if (!isValidUUID(dossierId)) return res.status(400).json({ error: 'ID invalide.' });

  try {
    let dossQ = supabase.from('dossiers_ab').select('nego_prix_initial, nego_offres, nego_statut, nego_ecart, nego_deadline, intention_score, bien_id');
    dossQ = dossQ.eq('id', dossierId);
    if (req.agentId) dossQ = dossQ.eq('agent_id', req.agentId);
    const { data: dossier, error } = await dossQ.maybeSingle();

    // Fallback si colonnes absentes
    if (error && error.message && error.message.includes('column')) {
      return res.json({ prix_initial: null, offres: [], ecart_restant: null, statut: null, deadline: null, progression: 0 });
    }
    if (!dossier) return res.status(404).json({ error: 'Dossier introuvable.' });

    const offres = Array.isArray(dossier.nego_offres) ? dossier.nego_offres : [];
    const prixInitial = dossier.nego_prix_initial || null;
    const ecart = dossier.nego_ecart || null;

    // Progression : % de l'écart initial comblé
    let progression = 0;
    if (prixInitial && offres.length > 0) {
      const premiereOffre = offres.find(o => o.type === 'offre');
      if (premiereOffre?.montant && prixInitial > premiereOffre.montant) {
        const ecartInitial = prixInitial - premiereOffre.montant;
        const ecartRestant = ecart || 0;
        progression = ecartInitial > 0 ? Math.round((1 - ecartRestant / ecartInitial) * 100) : 100;
        progression = Math.max(0, Math.min(100, progression));
      }
    }
    if (dossier.nego_statut === 'accord') progression = 100;

    // Prix du bien si pas de nego_prix_initial
    let prixAffiche = prixInitial;
    if (!prixAffiche && dossier.bien_id) {
      let bienQ = supabase.from('biens').select('prix').eq('id', dossier.bien_id);
      if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
      const { data: bien } = await bienQ.maybeSingle();
      prixAffiche = bien?.prix || null;
    }

    return res.json({
      prix_initial: prixAffiche,
      offres,
      ecart_restant: ecart,
      statut: dossier.nego_statut || null,
      deadline: dossier.nego_deadline || null,
      progression,
    });
  } catch (err) {
    console.error('[NEGO] GET erreur:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
