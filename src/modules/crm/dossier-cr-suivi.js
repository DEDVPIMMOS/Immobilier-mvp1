/**
 * routes/dossier-cr-suivi.js
 * POST /api/mvp2/dossier/:acqId/:bienId/cr-suivi — CR vendeur de suivi (J+12)
 * Extrait depuis dossiers-ab.js
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID, sanitizeForPrompt, groqFetch } = require('../../shared/helpers');
const { findDossierByAcqBien } = require('../relance/relance-pipeline');

router.post('/api/mvp2/dossier/:acqId/:bienId/cr-suivi', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  if (!process.env.GROQ_API_KEY) return res.status(503).json({ error: 'Groq non configuré.' });
  const { acqId, bienId } = req.params;
  if (!isValidUUID(acqId) || !isValidUUID(bienId)) return res.status(400).json({ error: 'UUIDs invalides.' });

  try {
    const { data: acq } = await supabase.from('acquereurs').select('nom, type_acheteur, intention_score, profil_social, points_forts, dealbreakers, objections').eq('id', acqId).single();
    if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });
    const { data: bien } = await supabase.from('biens').select('adresse').eq('id', bienId).maybeSingle();
    const dossier = await findDossierByAcqBien(acqId, bienId, req.agentId);
    if (!dossier) return res.status(404).json({ error: 'Dossier introuvable.' });

    let crManager = '';
    let agentSignature = 'Votre agent';
    if (dossier.dernier_job_id) {
      const { data: job } = await supabase.from('jobs').select('output_internal, input_meta_json').eq('id', dossier.dernier_job_id).single();
      crManager = job?.output_internal || '';
      agentSignature = job?.input_meta_json?.agent_signature || 'Votre agent';
    }

    const { data: events } = await supabase.from('timeline_events')
      .select('type_event, note, date_event, source')
      .eq('dossier_ab_id', dossier.id)
      .order('date_event', { ascending: true });
    const eventsContext = (events || []).map(function(e) {
      return (e.type_event || 'event') + ' : ' + (e.note || '').slice(0, 100);
    }).join('\n');

    const groqRes = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: `Tu es un agent immobilier qui rédige un compte rendu de suivi pour le propriétaire d'un bien, 10-15 jours après une visite.

Ce CR est HONNÊTE et RÉALISTE. Contrairement au CR post-visite qui était rassurant, celui-ci informe le propriétaire de la situation réelle.

RÈGLES :
- Si l'acquéreur n'a pas donné de nouvelles → le dire clairement : "Nous n'avons pas encore eu de retour de M. [Nom]"
- Si l'acquéreur a exprimé des réserves → expliquer pourquoi sans dramatiser : "M. [Nom] réfléchit encore, le [frein] reste un point de discussion"
- Si l'acquéreur veut avancer → le dire avec enthousiasme mesuré
- Si l'acquéreur est perdu → le dire avec tact : "M. [Nom] s'est orienté vers un autre bien"

TOUJOURS inclure :
1. Rappel de qui est l'acquéreur (profil, composition familiale)
2. État actuel de la situation (intéressé / en réflexion / perdu)
3. Ce qui bloque si quelque chose bloque
4. Prochaine étape prévue par l'agent
5. Note de conclusion professionnelle

TON : professionnel, transparent, pas alarmiste. Le proprio doit sentir que son agent maîtrise la situation même quand les nouvelles ne sont pas bonnes.
80 à 150 mots. Signer avec : ${agentSignature || 'Votre agent'}` },
          { role: 'user', content: sanitizeForPrompt(`ACQUÉREUR : ${acq.nom}
Profil : ${JSON.stringify(acq.profil_social || {})}
Score actuel : ${acq.intention_score}/10
Statut dossier : ${dossier.statut || 'en cours'}

BIEN : ${bien?.adresse || bienId}

CR MANAGER ORIGINAL (vrais freins) :
${crManager || 'Non disponible'}

POINTS FORTS : ${(acq.points_forts || []).join(', ') || 'non précisé'}
FREINS : ${(acq.dealbreakers || []).concat(acq.objections || []).join(', ') || 'aucun'}

ÉVÉNEMENTS DEPUIS LA VISITE :
${eventsContext || 'Aucun événement enregistré depuis la visite.'}

Rédige le CR de suivi pour le propriétaire.`, 6000) }
        ],
        temperature: 0.6, max_tokens: 400
      })
    });
    if (!groqRes.ok) throw new Error('Groq: ' + (await groqRes.text()));
    const data = await groqRes.json();
    const crSuivi = data.choices?.[0]?.message?.content?.trim() || '';

    const { error: errIns1 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossier.id, acquereur_id: acqId, bien_id: bienId,
      type: 'cr_vendeur_suivi', type_event: 'cr_vendeur_suivi',
      date: new Date().toISOString(), date_event: new Date().toISOString(),
      note: crSuivi, agent_id: req.agentId, source: 'auto'
    });
    if (errIns1) console.error('[CR-SUIVI] ✗ insert timeline cr_vendeur_suivi:', errIns1.message);

    return res.json({ success: true, cr_suivi: crSuivi, acquereur_nom: acq.nom, bien_adresse: bien?.adresse });
  } catch (err) {
    console.error('❌ [MVP2] POST cr-suivi:', err);
    return res.status(500).json({ error: 'Erreur interne.' });
  }
});

module.exports = router;
