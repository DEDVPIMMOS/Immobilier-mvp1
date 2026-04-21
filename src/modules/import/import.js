/**
 * routes/import.js
 * Endpoints d'import CSV — biens, acquéreurs, visites + enrichissement IA
 * Montage : router.use(requireAuth, mustHaveAgent, require('./import'))
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { groqFetch } = require('../../shared/helpers');
const { requireAdmin } = require('../../shared/middleware');

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

/* ── helpers ────────────────────────────────────────────── */

function normalizeAddr(s) {
  if (!s) return '';
  return String(s).toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeName(s) {
  if (!s) return '';
  return String(s).toLowerCase().replace(/\s+/g, ' ').trim();
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ── POST /api/mvp2/import/biens ───────────────────────── */

router.post('/api/mvp2/import/biens', requireAdmin, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const rows = req.body;
  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'Array de biens requis.' });

  let created = 0, skipped = 0;
  const errors = [];

  for (const r of rows) {
    const adresse = String(r.adresse || '').trim();
    if (!adresse) { skipped++; continue; }

    const payload = { adresse };
    if (r.prix != null && r.prix !== '') payload.prix = Number(r.prix) || null;
    if (r.surface != null && r.surface !== '') payload.surface = Number(r.surface) || null;
    if (r.nb_pieces != null && r.nb_pieces !== '') payload.nb_pieces = Number(r.nb_pieces) || null;
    if (r.description) payload.description = String(r.description).trim();
    if (req.agentId) payload.agent_id = req.agentId;

    const { error } = await supabase.from('biens').insert(payload).select('id').single();
    if (error) {
      if (error.code === '23505') { skipped++; }
      else { errors.push({ adresse, message: error.message }); }
    } else {
      created++;
    }
  }

  console.log(`[IMPORT] Biens: ${created} créés, ${skipped} ignorés, ${errors.length} erreurs`);
  return res.json({ created, skipped, errors });
});

/* ── POST /api/mvp2/import/acquereurs ──────────────────── */

router.post('/api/mvp2/import/acquereurs', requireAdmin, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const rows = req.body;
  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'Array d\'acquéreurs requis.' });

  let created = 0, skipped = 0;
  const errors = [];

  for (const r of rows) {
    const nom = String(r.nom || '').trim();
    if (!nom) { skipped++; continue; }

    const payload = {
      nom,
      type_acheteur: r.type_projet || r.type_acheteur || null,
      prix_max: r.budget_max ? Number(r.budget_max) : null,
      intention_score: 5,
      statut_suivi: r.statut || 'tiede',
      nombre_visites: 0,
      created_at: new Date().toISOString(),
    };
    if (r.email) payload.email = String(r.email).trim();
    if (r.telephone || r.mobile) payload.telephone = String(r.telephone || r.mobile).trim();
    if (r.commentaire) payload.action_suggeree = String(r.commentaire).trim().slice(0, 500);
    if (req.agentId) payload.agent_id = req.agentId;

    const { data, error } = await supabase.from('acquereurs').insert(payload).select('id, nom').single();
    if (error) {
      if (error.code === '23505') { skipped++; }
      else { errors.push({ nom, message: error.message }); }
    } else {
      created++;
    }
  }

  console.log(`[IMPORT] Acquéreurs: ${created} créés, ${skipped} ignorés, ${errors.length} erreurs`);
  return res.json({ created, skipped, errors });
});

/* ── POST /api/mvp2/import/visites ─────────────────────── */

router.post('/api/mvp2/import/visites', requireAdmin, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const rows = req.body;
  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'Array de visites requis.' });

  // Pre-fetch biens + acquéreurs for matching
  const { data: allBiens } = await supabase.from('biens').select('id, adresse');
  const { data: allAcqs } = await supabase.from('acquereurs').select('id, nom');

  const bienMap = new Map();
  for (const b of (allBiens || [])) bienMap.set(normalizeAddr(b.adresse), b.id);

  const acqMap = new Map();
  for (const a of (allAcqs || [])) acqMap.set(normalizeName(a.nom), a.id);

  let created = 0, dossiersCreated = 0, unmatched = 0;
  const dossierScores = new Map(); // dossier_ab_id → { visites: [], lastDate }

  for (const r of rows) {
    const bienAddr = normalizeAddr(r.bien_adresse);
    const contactNom = normalizeName(r.contact_nom);
    const bienId = bienMap.get(bienAddr) || null;
    const acqId = acqMap.get(contactNom) || null;

    if (!bienId || !acqId) { unmatched++; continue; }

    // Find or create dossier_ab
    let { data: dossier } = await supabase
      .from('dossiers_ab')
      .select('id, nb_visites')
      .eq('acquereur_id', acqId)
      .eq('bien_id', bienId)
      .maybeSingle();

    if (!dossier) {
      const { data: newD, error: errDossIns } = await supabase
        .from('dossiers_ab')
        .insert({ acquereur_id: acqId, bien_id: bienId, nb_visites: 0, intention_score: 5, agent_id: req.agentId })
        .select('id, nb_visites')
        .single();
      if (errDossIns) console.error('[IMPORT] ✗ insert dossier_ab:', errDossIns.message);
      dossier = newD;
      if (dossier) dossiersCreated++;
    }
    if (!dossier) { unmatched++; continue; }

    // Create timeline event
    const visitDate = r.date ? new Date(r.date).toISOString() : new Date().toISOString();
    const note = [r.compte_rendu, r.avis, r.resultat].filter(Boolean).join(' — ');

    const { error: errTlIns } = await supabase.from('timeline_events').insert({
      acquereur_id: acqId,
      bien_id: bienId,
      dossier_ab_id: dossier.id,
      type: 'visite_importee',
      type_event: 'visite_importee',
      date: visitDate,
      date_event: visitDate,
      note: note || 'Visite importée',
      agent_id: req.agentId,
      source: 'import_csv',
    });
    if (errTlIns) console.error('[IMPORT] ✗ insert timeline visite_importee:', errTlIns.message);

    // Increment nb_visites
    const newCount = (dossier.nb_visites || 0) + 1;
    const { error: errUpdVis } = await supabase.from('dossiers_ab').update({ nb_visites: newCount }).eq('id', dossier.id);
    if (errUpdVis) console.error('[IMPORT] ✗ update nb_visites:', errUpdVis.message);

    // Track for scoring
    if (!dossierScores.has(dossier.id)) dossierScores.set(dossier.id, { count: 0, lastDate: null, note: '' });
    const ds = dossierScores.get(dossier.id);
    ds.count++;
    const d = new Date(visitDate);
    if (!ds.lastDate || d > ds.lastDate) ds.lastDate = d;
    ds.note += ' ' + note;
    created++;
  }

  // Calculate initial scores
  const now = Date.now();
  for (const [dossierId, info] of dossierScores) {
    let score = 4;
    if (info.count >= 3) score = 7;
    else if (info.count >= 2) score = 6;

    if (info.lastDate && (now - info.lastDate.getTime()) > 30 * 24 * 60 * 60 * 1000) score -= 2;

    const noteLower = info.note.toLowerCase();
    if (noteLower.includes('offre') || noteLower.includes('compromis')) score = 9;

    score = clamp(score, 1, 10);
    const { error: errUpdScore } = await supabase.from('dossiers_ab').update({ intention_score: score }).eq('id', dossierId);
    if (errUpdScore) console.error('[IMPORT] ✗ update intention_score:', errUpdScore.message);
  }

  console.log(`[IMPORT] Visites: ${created} créées, ${dossiersCreated} dossiers, ${unmatched} non matchées`);
  return res.json({ created, dossiers_created: dossiersCreated, unmatched });
});

/* ── POST /api/mvp2/dossier/:id/enrich-import ──────────── */

router.post('/api/mvp2/dossier/:id/enrich-import', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!GROQ_API_KEY) return res.status(503).json({ error: 'GROQ_API_KEY manquante.' });
  const { id } = req.params;

  // Gather context
  const [dossierRes, eventsRes] = await Promise.all([
    supabase.from('dossiers_ab').select('*, acquereurs(*), biens(*)').eq('id', id).single(),
    supabase.from('timeline_events').select('*').eq('dossier_ab_id', id).order('date', { ascending: true }),
  ]);
  if (dossierRes.error || !dossierRes.data) return res.status(404).json({ error: 'Dossier introuvable.' });

  const dossier = dossierRes.data;
  const events = eventsRes.data || [];
  const acq = dossier.acquereurs || {};
  const bien = dossier.biens || {};

  const timelineText = events.map(e => `[${e.date?.slice(0, 10)}] ${e.type_event}: ${e.note || ''}`).join('\n');

  const prompt = `Tu es un expert immobilier senior. Voici l'historique complet d'un dossier acquéreur × bien.

ACQUÉREUR : ${acq.nom || 'Inconnu'} — budget max ${acq.prix_max || '?'}€, type ${acq.type_acheteur || '?'}
BIEN : ${bien.adresse || 'Inconnu'} — ${bien.prix || '?'}€, ${bien.surface || '?'}m², ${bien.nb_pieces || '?'} pièces
VISITES : ${dossier.nb_visites || 0}
SCORE ACTUEL : ${dossier.intention_score || 5}/10

TIMELINE :
${timelineText || 'Aucun événement'}

Analyse ce dossier et retourne UNIQUEMENT un JSON valide :
{
  "points_forts": ["...", "..."],
  "points_faibles": ["...", "..."],
  "freins": ["...", "..."],
  "profil_acheteur": "résidence principale / investisseur / pied-à-terre / ...",
  "prochain_move": "relance dans X jours sur [frein ou point fort]",
  "synthese": "Résumé en 3 phrases de tout ce qu'on sait sur ce dossier."
}`;

  try {
    const groqRes = await groqFetch(GROQ_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        max_tokens: 1000,
      }),
    }, 30000);

    if (!groqRes.ok) throw new Error('Groq: ' + (await groqRes.text()));
    const data = await groqRes.json();
    const raw = data.choices?.[0]?.message?.content || '{}';

    // Extract JSON from response
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Pas de JSON dans la réponse Groq');
    const enrichment = JSON.parse(jsonMatch[0]);

    // Update dossier_ab
    const update = {};
    if (enrichment.points_forts) update.points_forts = enrichment.points_forts;
    if (enrichment.points_faibles) update.points_faibles = enrichment.points_faibles;
    if (enrichment.freins) update.freins = enrichment.freins;
    if (enrichment.synthese) update.synthese = enrichment.synthese;
    if (enrichment.prochain_move) update.prochain_move = enrichment.prochain_move;

    if (Object.keys(update).length) {
      const { error: errUpdEnrich } = await supabase.from('dossiers_ab').update(update).eq('id', id);
      if (errUpdEnrich) console.error('[IMPORT] ✗ update dossier enrichment:', errUpdEnrich.message);
    }

    // Update acquéreur profil if available
    if (enrichment.profil_acheteur && acq.id) {
      const { error: errUpdProfil } = await supabase.from('acquereurs').update({ type_acheteur: enrichment.profil_acheteur }).eq('id', acq.id);
      if (errUpdProfil) console.error('[IMPORT] ✗ update acquereur profil:', errUpdProfil.message);
    }

    // Create relance action if score >= 4
    if ((dossier.intention_score || 5) >= 4 && enrichment.prochain_move) {
      const { error: errInsRelance } = await supabase.from('actions_suivi').insert({
        acquereur_id: acq.id,
        bien_id: bien.id,
        dossier_ab_id: id,
        type: 'relance', type_action: 'relance',
        action_suggeree: enrichment.prochain_move,
        statut: 'a_faire',
        date_prevue: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        agent_id: req.agentId,
        source: 'import_enrichment',
      });
      if (errInsRelance) console.error('[IMPORT] ✗ insert action relance enrichment:', errInsRelance.message);
    }

    console.log(`[IMPORT] Enrichi dossier ${id}: ${enrichment.points_forts?.length || 0} pts forts, score ${dossier.intention_score}`);
    return res.json({ success: true, enrichment });
  } catch (err) {
    console.error(`[IMPORT] Enrichissement échoué dossier ${id}:`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
