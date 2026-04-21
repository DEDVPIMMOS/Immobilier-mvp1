/**
 * matchmaker-interne.js — Matching acquéreur × biens du portefeuille agence
 * GET /api/mvp2/acquereur/:id/matchs-internes
 */

const express = require('express');
const router = express.Router();
const { supabase } = require('../../shared/supabase');
const { isValidUUID, groqFetch, sanitizeForPrompt } = require('../../shared/helpers');

// Score budget (40 pts max)
function scoreBudget(prix, prixIdeal, prixMax) {
  if (!prix || (!prixIdeal && !prixMax)) return 0;
  if (prixIdeal && prix <= prixIdeal) return 40;
  if (prixMax && prix <= prixMax) return 30;
  if (prixMax && prix <= prixMax * 1.1) return 15;
  return 0;
}

// Score critères (30 pts max)
function scoreCriteres(bien, profil) {
  let s = 0;
  const reasons = [];
  if (profil.nb_pieces && bien.nb_pieces) {
    if (bien.nb_pieces >= profil.nb_pieces) { s += 10; reasons.push(`${bien.nb_pieces} pièces`); }
  }
  if (profil.surface && bien.surface) {
    if (bien.surface >= profil.surface * 0.9 && bien.surface <= profil.surface * 1.1) { s += 10; reasons.push(`${bien.surface}m²`); }
    else if (bien.surface >= profil.surface * 0.8) { s += 5; }
  }
  if (profil.secteur && bien.adresse) {
    if (bien.adresse.toLowerCase().includes(profil.secteur.toLowerCase())) { s += 10; reasons.push(profil.secteur); }
  }
  return { score: s, reasons };
}

// Score historique (20 pts max)
function scoreHistorique(bien, pointsForts, dealbreakers) {
  let s = 0;
  const pos = [];
  const neg = [];
  const desc = (bien.description || '').toLowerCase();
  const adresse = (bien.adresse || '').toLowerCase();

  // Dealbreakers
  let hasDealbreaker = false;
  (dealbreakers || []).forEach(db => {
    if (desc.includes(String(db).toLowerCase()) || adresse.includes(String(db).toLowerCase())) {
      hasDealbreaker = true;
      neg.push(String(db));
    }
  });
  if (!hasDealbreaker) s += 10;

  // Points forts
  (pointsForts || []).forEach(pf => {
    if (desc.includes(String(pf).toLowerCase())) {
      s = Math.min(s + 5, 20);
      pos.push(String(pf));
    }
  });

  return { score: s, pos, neg };
}

// Score fraîcheur (10 pts max)
function scoreFraicheur(bien) {
  if (!bien.created_at) return 2;
  const age = Date.now() - new Date(bien.created_at).getTime();
  const jours = age / (24 * 60 * 60 * 1000);
  if (jours < 7) return 10;
  if (jours < 28) return 5;
  return 2;
}

router.get('/api/mvp2/acquereur/:id/matchs-internes', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré.' });
  const acqId = req.params.id;
  if (!isValidUUID(acqId)) return res.status(400).json({ error: 'ID invalide.' });

  try {
    // 1. Profil acquéreur
    const { data: acq } = await supabase.from('acquereurs')
      .select('id, nom, prix_ideal, prix_max, profil_social, points_forts, dealbreakers, type_acheteur')
      .eq('id', acqId).maybeSingle();
    if (!acq) return res.status(404).json({ error: 'Acquéreur introuvable.' });

    const profSocial = acq.profil_social || {};
    const profil = {
      nb_pieces: profSocial.nb_pieces || profSocial.nb_adultes ? (profSocial.nb_adultes || 0) + (profSocial.nb_enfants || 0) + 1 : null,
      surface: profSocial.surface || null,
      secteur: profSocial.secteur || profSocial.quartier || null,
    };

    // Si aucun critère → pas de match possible
    if (!acq.prix_ideal && !acq.prix_max && !profil.nb_pieces && !profil.surface) {
      return res.json({ matchs: [] });
    }

    // 2. Tous les biens de l'agence
    let bienQ = supabase.from('biens').select('id, adresse, prix, surface, nb_pieces, description, created_at');
    if (req.agentId) bienQ = bienQ.eq('agent_id', req.agentId);
    const { data: biens } = await bienQ;
    if (!biens || biens.length === 0) return res.json({ matchs: [] });

    // 3. Dossiers déjà existants (biens déjà visités)
    const { data: dossiers } = await supabase.from('dossiers_ab')
      .select('id, bien_id').eq('acquereur_id', acqId);
    const visitedMap = new Map((dossiers || []).map(d => [d.bien_id, d.id]));

    // 4. Scoring
    const matchs = biens.map(bien => {
      const budgetScore = scoreBudget(bien.prix, acq.prix_ideal, acq.prix_max);
      const { score: critScore, reasons: critReasons } = scoreCriteres(bien, profil);
      const { score: histScore, pos: histPos, neg: histNeg } = scoreHistorique(bien, acq.points_forts, acq.dealbreakers);
      const fraicheur = scoreFraicheur(bien);
      const total = budgetScore + critScore + histScore + fraicheur;

      if (total < 50) return null;

      const raisonsPos = [];
      if (budgetScore >= 30) raisonsPos.push(`Budget OK (${(bien.prix || 0).toLocaleString()}€)`);
      raisonsPos.push(...critReasons.map(r => `${r} ✓`));
      raisonsPos.push(...histPos.map(p => `${p} ✓`));
      if (fraicheur >= 10) raisonsPos.push('Bien récent');

      return {
        bien_id: bien.id, adresse: bien.adresse, prix: bien.prix,
        surface: bien.surface, nb_pieces: bien.nb_pieces,
        score_compatibilite: total,
        raisons_positives: raisonsPos,
        raisons_negatives: histNeg,
        deja_visite: visitedMap.has(bien.id),
        dossier_ab_id: visitedMap.get(bien.id) || null,
      };
    }).filter(Boolean).sort((a, b) => b.score_compatibilite - a.score_compatibilite).slice(0, 5);

    // 5. Enrichissement Groq optionnel pour top matchs (score > 70)
    for (const m of matchs) {
      if (m.score_compatibilite <= 70 || !process.env.GROQ_API_KEY) continue;
      try {
        const r = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'llama-3.1-8b-instant',
            messages: [
              { role: 'system', content: 'Tu es un conseiller immobilier. Rédige en 2 phrases pourquoi ce bien correspond à cet acquéreur. Mentionne le point fort principal et le risque principal. Pas de score numérique.' },
              { role: 'user', content: sanitizeForPrompt(`Acquéreur : budget ${acq.prix_ideal || '?'}-${acq.prix_max || '?'}€, recherche ${profil.nb_pieces || '?'} pièces, ${profil.surface || '?'}m², secteur ${profil.secteur || '?'}.\nBien : ${m.adresse}, ${(m.prix || 0).toLocaleString()}€, ${m.surface || '?'}m², ${m.nb_pieces || '?'} pièces.\nPoints positifs : ${m.raisons_positives.join(', ')}\nPoints négatifs : ${m.raisons_negatives.join(', ') || 'aucun'}`, 1000) }
            ],
            temperature: 0.3, max_tokens: 150,
          }),
        }, 10000);
        if (r.ok) {
          const data = await r.json();
          m.recommandation_ia = (data.choices?.[0]?.message?.content || '').trim();
        }
      } catch (_) {}
    }

    return res.json({ matchs });
  } catch (err) {
    console.error('[matchmaker-interne]', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// findMatchsForNewBien retiré : remplacé par src/modules/matchmaker/ (scorer/matcher/notifier)
// Cette route GET /matchs-internes reste pour le dashboard (inverse acquéreur → biens).

module.exports = router;
