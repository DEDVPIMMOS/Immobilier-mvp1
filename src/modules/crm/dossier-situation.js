/**
 * routes/dossier-situation.js
 * POST /api/mvp2/dossier/:acqId/:bienId/update-situation
 * Extrait depuis dossiers-ab.js
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { supabase } = require('../../shared/supabase');
const { isValidUUID } = require('../../shared/helpers');
const { findDossierByAcqBien } = require('../relance/relance-pipeline');

const uploadSituation = multer({ dest: path.join(__dirname, '..', '..', 'data', 'tmp'), limits: { fileSize: 25 * 1024 * 1024 } });

router.post('/api/mvp2/dossier/:acqId/:bienId/update-situation', uploadSituation.single('audio'), async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });
  const { acqId, bienId } = req.params;
  if (!isValidUUID(acqId) || !isValidUUID(bienId)) return res.status(400).json({ error: 'UUIDs invalides.' });

  let contenu = typeof req.body?.contenu === 'string' ? req.body.contenu.slice(0, 10000) : '';
  // Mode vocal : transcrire l'audio d'abord
  if (req.file) {
    try {
      const { transcribeWithGroqWhisper } = require('../pipeline/pipeline');
      contenu = await transcribeWithGroqWhisper(req.file.path);
      console.log(`[update-situation] Transcription vocale: ${contenu.length} chars`);
    } catch (trErr) {
      console.error('[update-situation] Transcription échouée:', trErr.message);
      return res.status(500).json({ error: 'Transcription vocale échouée.' });
    } finally {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }
  }
  if (!contenu || !contenu.trim()) return res.status(400).json({ error: 'contenu requis.' });

  try {
    const dossier = await findDossierByAcqBien(acqId, bienId, req.agentId);
    if (!dossier) return res.status(404).json({ error: 'Dossier introuvable.' });
    const ancienScore = dossier.intention_score || 5;

    const { sanitizeForPrompt, groqFetch } = require('../../shared/helpers');
    const groqRes = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: `Tu es un assistant CRM immobilier. L'agent vient de documenter ce qui s'est passé avec un acquéreur. Analyse son message et extrais :
1. resume: résumé factuel en une phrase
2. score_delta: ajustement du score d'intention (-3 à +3). Exemples : "Veut une contre-visite" → +2, "A fait une offre" → +3, "Ne répond plus" → -2, "A signé ailleurs" → -3
3. nouvelle_etape: étape franchie (contre_visite, offre, compromis, acte_final, null si aucune)
4. nouveau_statut: si le statut change (perdu, en_negociation, null si inchangé)
5. note_timeline: texte court à ajouter dans la timeline

Réponds UNIQUEMENT en JSON valide :
{"resume":"string","score_delta":0,"nouvelle_etape":null,"nouveau_statut":null,"note_timeline":"string"}` },
          { role: 'user', content: sanitizeForPrompt(contenu.trim(), 4000) }
        ],
        temperature: 0.2, max_tokens: 300,
        response_format: { type: 'json_object' }
      })
    });
    if (!groqRes.ok) throw new Error('Groq: ' + (await groqRes.text()));
    const groqData = await groqRes.json();
    const raw = groqData.choices?.[0]?.message?.content || '{}';
    let analysis;
    try { analysis = JSON.parse(raw); } catch (_) { analysis = { resume: contenu.trim().slice(0, 100), score_delta: 0, nouvelle_etape: null, nouveau_statut: null, note_timeline: contenu.trim().slice(0, 200) }; }

    const nouveauScore = Math.max(0, Math.min(10, ancienScore + (analysis.score_delta || 0)));
    const { deriveStatutFromScore } = require('../scoring/score');
    const updatePayload = { intention_score: nouveauScore, statut: analysis.nouveau_statut || deriveStatutFromScore(nouveauScore) };
    let dosUpd = supabase.from('dossiers_ab').update(updatePayload).eq('id', dossier.id);
    if (req.agentId) dosUpd = dosUpd.eq('agent_id', req.agentId);
    const { error: errUpd1 } = await dosUpd;
    if (errUpd1) console.error('[update-situation] ✗ update dossiers_ab:', errUpd1.message);
    let acqUpd = supabase.from('acquereurs').update({ intention_score: nouveauScore, statut_suivi: updatePayload.statut }).eq('id', acqId);
    if (req.agentId) acqUpd = acqUpd.eq('agent_id', req.agentId);
    const { error: errUpd2 } = await acqUpd;
    if (errUpd2) console.error('[update-situation] ✗ update acquereurs:', errUpd2.message);

    const { error: errIns1 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossier.id, acquereur_id: acqId, bien_id: bienId,
      type: 'update_agent', type_event: 'update_agent',
      date: new Date().toISOString(), date_event: new Date().toISOString(),
      note: analysis.note_timeline || analysis.resume || contenu.trim().slice(0, 200),
      agent_id: req.agentId, source: 'agent'
    });
    if (errIns1) console.error('[update-situation] ✗ insert timeline update_agent:', errIns1.message);

    if (analysis.nouvelle_etape) {
      const { error: errIns2 } = await supabase.from('timeline_events').insert({
        dossier_ab_id: dossier.id, acquereur_id: acqId, bien_id: bienId,
        type: analysis.nouvelle_etape, type_event: analysis.nouvelle_etape,
        date: new Date().toISOString(), date_event: new Date().toISOString(),
        note: analysis.resume, agent_id: req.agentId, source: 'agent'
      });
      if (errIns2) console.error('[update-situation] ✗ insert timeline etape:', errIns2.message);
    }

    const etapeLabel = { contre_visite: 'Contre-visite', offre: 'Offre', compromis: 'Compromis', acte_final: 'Acte final' };
    const etapeMsg = analysis.nouvelle_etape ? ` ${etapeLabel[analysis.nouvelle_etape] || analysis.nouvelle_etape} ajoutée dans le suivi.` : '';
    return res.json({
      success: true,
      resume: analysis.resume,
      nouveau_score: nouveauScore,
      ancien_score: ancienScore,
      etape_ajoutee: analysis.nouvelle_etape || null,
      message_confirmation: `OK noté : ${analysis.resume}. Score passe à ${nouveauScore}/10.${etapeMsg}`
    });
  } catch (err) {
    console.error('❌ [MVP2] POST update-situation:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
