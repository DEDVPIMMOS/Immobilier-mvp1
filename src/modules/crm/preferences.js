/**
 * routes/preferences.js
 * GET/PUT préférences agent (délais relance, CR suivi)
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { requireAuth } = require('../../middleware/auth');

const DEFAULTS = {
  relance_coup_de_coeur_delai: 'J+1',
  relance_interesse_delai: 'J+3',
  relance_pas_convaincu_delai: 'J+7',
  relance_perdu_delai: null,
  cr_suivi_delai: 'J+12',
};

// GET /api/mvp2/preferences
router.get('/api/mvp2/preferences', requireAuth, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  try {
    let q = supabase.from('agent_preferences').select('*');
    q = req.agentId ? q.eq('agent_id', req.agentId) : q.is('agent_id', null);
    const { data } = await q.maybeSingle();
    return res.json(data || DEFAULTS);
  } catch (err) {
    console.error('❌ [PREFS] GET:', err.message);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

// PUT /api/mvp2/preferences
router.put('/api/mvp2/preferences', requireAuth, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const allowed = ['relance_coup_de_coeur_delai', 'relance_interesse_delai', 'relance_pas_convaincu_delai', 'relance_perdu_delai', 'cr_suivi_delai'];
  const payload = { updated_at: new Date().toISOString() };
  for (const key of allowed) {
    if (req.body[key] !== undefined) payload[key] = req.body[key] || null;
  }
  const agentId = req.agentId || null;
  try {
    // Chercher la row existante (IS NULL pour agent_id null)
    let findQ = supabase.from('agent_preferences').select('id');
    findQ = agentId ? findQ.eq('agent_id', agentId) : findQ.is('agent_id', null);
    const { data: existing } = await findQ.maybeSingle();

    let data, error;
    if (existing) {
      ({ data, error } = await supabase.from('agent_preferences').update(payload).eq('id', existing.id).select().single());
    } else {
      ({ data, error } = await supabase.from('agent_preferences').insert({ ...payload, agent_id: agentId }).select().single());
    }
    if (error) throw error;
    return res.json({ success: true, preferences: data });
  } catch (err) {
    console.error('❌ [PREFS] PUT:', err.message);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
