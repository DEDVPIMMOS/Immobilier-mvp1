/**
 * routes/matchmaker.js
 * GET /api/mvp2/acquereur/:id/matchmaker — Matching acquéreur × biens externes
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');
const { updateAcquereurEmbedding } = require('../relance/embedding');
const { sanitizeForPrompt, groqFetch } = require('../../shared/helpers');

// GET /api/mvp2/acquereur/:id/matchmaker
router.get('/api/mvp2/acquereur/:id/matchmaker', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  if (!isValidUUID(acqId)) return res.status(400).json({ error: 'ID invalide.' });

  try {
    // 1. Charger acquéreur
    let acqQ = supabase.from('acquereurs').select('id, nom, profil_embedding, profil_resume, prix_ideal, prix_max, points_forts, dealbreakers, objections').eq('id', acqId);
    if (req.agentId) acqQ = acqQ.eq('agent_id', req.agentId);
    const { data: acq } = await acqQ.single();
    if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });

    // Générer embedding à la volée si absent
    let profilResume = acq.profil_resume;
    let embedding = acq.profil_embedding;
    if (!embedding) {
      console.log(`[MATCHMAKER] Génération embedding pour ${acq.nom}...`);
      const result = await updateAcquereurEmbedding(acqId, req.agentId);
      profilResume = result.profil_resume;
      embedding = `[${result.embedding.join(',')}]`;
    }

    // 2. Recherche vectorielle
    const { data: biensRaw, error: searchErr } = await supabase.rpc('match_biens_externes', {
      query_embedding: embedding,
      match_count: 20,
    });

    // Fallback si la RPC n'existe pas : query directe
    let biens = biensRaw;
    if (searchErr || !biens) {
      console.warn('[MATCHMAKER] RPC fallback, query directe');
      const { data: fallback } = await supabase
        .from('biens_externes')
        .select('*')
        .not('embedding', 'is', null)
        .limit(20);
      biens = fallback || [];
    }

    // 3. Filtrer les aberrants
    const prixMax = acq.prix_max ? acq.prix_max * 1.2 : Infinity;
    // Moyenne surface visitée
    let dosQ = supabase.from('dossiers_ab').select('bien_id').eq('acquereur_id', acqId);
    if (req.agentId) dosQ = dosQ.eq('agent_id', req.agentId);
    const { data: dossiers } = await dosQ;
    let surfaceMin = 0;
    if (dossiers?.length) {
      const bienIds = dossiers.map(d => d.bien_id).filter(Boolean);
      if (bienIds.length) {
        let bvQ = supabase.from('biens').select('surface').in('id', bienIds);
        if (req.agentId) bvQ = bvQ.eq('agent_id', req.agentId);
        const { data: biensVisites } = await bvQ;
        const surfaces = (biensVisites || []).map(b => b.surface).filter(Boolean);
        if (surfaces.length) surfaceMin = Math.round(surfaces.reduce((a, b) => a + b, 0) / surfaces.length * 0.7);
      }
    }

    const filtered = biens.filter(b => {
      if (b.prix && b.prix > prixMax) return false;
      if (b.surface && surfaceMin && b.surface < surfaceMin) return false;
      return true;
    }).slice(0, 10);

    if (!filtered.length) return res.json({ success: true, profil_resume: profilResume, matchs: [] });

    // 4. Scoring Groq
    const biensContext = filtered.map((b, i) => (
      `#${i + 1} — ${b.adresse || '?'}, ${b.ville || ''} ${b.code_postal || ''}\nPrix : ${b.prix || '?'}€ | Surface : ${b.surface || '?'}m² | Pièces : ${b.nb_pieces || '?'} | Chambres : ${b.nb_chambres || '?'}\nÉtage : ${b.etage || '?'} | DPE : ${b.dpe || '?'}\nDescription : ${(b.description || '').slice(0, 200)}\nAgence : ${b.agence_nom || '?'}`
    )).join('\n\n');

    const freins = [...(acq.dealbreakers || []), ...(acq.objections || [])].slice(0, 5);
    const groqRes = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: `Tu es un expert en matching immobilier. Analyse ces biens par rapport au profil acquéreur et donne un score de compatibilité pour chacun.

Pour chaque bien, donne :
- score : 0-100
- points_match : array de strings (ce qui correspond)
- points_mismatch : array de strings (ce qui ne correspond pas)
- justification : une phrase courte

Réponds UNIQUEMENT en JSON : {"matchs":[{"index":1,"score":85,"points_match":["..."],"points_mismatch":["..."],"justification":"..."}]}
Trie par score décroissant.` },
          { role: 'user', content: sanitizeForPrompt(`PROFIL ACQUÉREUR :\n${profilResume}\n\nBudget : ${acq.prix_ideal || '?'}€ idéal — ${acq.prix_max || '?'}€ max\nCritères : ${(acq.points_forts || []).join(', ') || 'non précisé'}\nFreins : ${freins.join(', ') || 'aucun'}\n\nBIENS À SCORER :\n${biensContext}`, 8000) }
        ],
        temperature: 0.3, max_tokens: 2000,
        response_format: { type: 'json_object' },
      }),
    });

    let scores = [];
    if (groqRes.ok) {
      const data = await groqRes.json();
      const raw = data.choices?.[0]?.message?.content || '{}';
      try { scores = JSON.parse(raw).matchs || []; } catch (_) { console.warn('[MATCHMAKER] JSON parse échoué'); }
    } else {
      console.error('[MATCHMAKER] Groq scoring échoué:', await groqRes.text());
    }

    // 5. Assembler la réponse
    const matchs = scores.map(s => {
      const bien = filtered[s.index - 1];
      if (!bien) return null;
      return {
        bien_id: bien.id,
        score: s.score,
        prix: bien.prix,
        surface: bien.surface,
        nb_pieces: bien.nb_pieces,
        adresse: bien.adresse,
        ville: bien.ville,
        quartier: bien.quartier,
        photos: bien.photos || [],
        agence_nom: bien.agence_nom,
        url: bien.url,
        points_match: s.points_match || [],
        points_mismatch: s.points_mismatch || [],
        justification: s.justification || '',
      };
    }).filter(Boolean).sort((a, b) => b.score - a.score);

    return res.json({ success: true, profil_resume: profilResume, matchs });
  } catch (err) {
    console.error('❌ [MATCHMAKER]', err.message);
    return res.status(500).json({ error: 'Erreur matchmaker.' });
  }
});

module.exports = router;
