/**
 * qualification.js — /qualification + vocal → fiche acquéreur structurée
 *
 * Flow :
 *   1. Agent envoie texte "/qualification" → state='attente_qualification_vocal'
 *   2. Agent envoie vocal → handleAudioMessage détecte le state → handleQualificationVocal
 *   3. Transcription Deepgram → extraction Groq → INSERT acquereurs + timeline_events → reply formaté
 *
 * Règle absolue : champ absent dans le vocal = null. Jamais inventer.
 */

const { sendTextMessage } = require('./client');
const { supabase } = require('../../shared/supabase');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');
const { getAgentByPhone } = require('../../shared/agentContext');
const { findBiensForAcquereur } = require('../matchmaker/matcher');
const errorLog = require('../../shared/error-logger');

const VALID_MATURITE = ['offre_faite', 'a_visite', 'premiere_recherche'];
const VALID_SCORE = ['CHAUD', 'TIEDE', 'FROID'];

// Mapping score textuel → intention_score (cohérent avec les boutons 9/6/3 du pilote)
const SCORE_TO_INT = { CHAUD: 9, TIEDE: 6, FROID: 3 };

// Mapping maturite → statut_suivi acquereurs
const MATURITE_TO_STATUT = {
  offre_faite: 'offre',
  a_visite: 'visite',
  premiere_recherche: 'nouveau',
};

const EXTRACTION_PROMPT = `Tu extrais les infos d'une qualification vocale d'acquéreur immobilier.
Réponds UNIQUEMENT avec un JSON strict avec ces champs :
{
  "nom": string | null,
  "budget_min": number | null,         // en euros
  "budget_max": number | null,         // en euros
  "type_bien": string | null,          // ex: "appartement", "maison", "duplex", "studio"
  "secteur": string | null,            // arrondissement, ville ou quartier
  "maturite": "offre_faite" | "a_visite" | "premiere_recherche" | null,
  "financement": string | null,        // ex: "comptant", "crédit", "prêt accordé", "à valider"
  "frein": string | null,              // un seul frein principal ; si plusieurs, le plus bloquant
  "motivation_score": number           // entier 1-10, OBLIGATOIRE, basé sur les signaux de motivation (voir ci-dessous)
}

RÈGLES ABSOLUES :
- Si une info N'EST PAS explicitement mentionnée dans le vocal → null. Jamais inventer.
- Pas de paraphrase, pas d'interprétation : copie ce que l'agent dit.
- Budgets : convertir "500K" → 500000, "1,2M" → 1200000, "deux cent cinquante mille" → 250000.
- maturite : "il a fait une offre" / "offre déposée" → offre_faite ; "il a visité" / "deuxième visite" → a_visite ; "première recherche" / "vient de commencer" → premiere_recherche.
- Si la phrase dit "pas de budget précis" → budget_min ET budget_max = null.

MOTIVATION_SCORE (1-10) — TOUJOURS REMPLI, jamais null. Note la motivation réelle de l'acquéreur, INDÉPENDAMMENT de sa maturité de recherche. Un acquéreur en "première recherche" peut être très motivé.
Signaux qui FONT MONTER le score :
  • Urgence explicite ("doit acheter avant fin de mois", "déménagement urgent", "bébé arrive", "mutation pro")
  • Budget solide / financement bouclé ("prêt accordé", "comptant", "apport conséquent", "deuxième résidence")
  • Bien précis demandé (critères pointus : "T3 avec balcon sud, 11ème, étage élevé", "exactement ce type de bien")
  • Achat raté récent / frustration ("a perdu une offre", "s'est fait doubler", "cherche depuis 6 mois sans succès")
  • Décision claire ("on est prêts à signer", "veut visiter cette semaine", "on a vendu, faut racheter")
Signaux qui FONT BAISSER le score :
  • Vague / exploratoire ("regarde un peu", "voir ce qui se fait", "pas pressé")
  • Budget flou ou financement non validé
  • Critères larges ou contradictoires
  • Pas de timeline ni d'échéance
Barème :
  7-10 = très motivé (urgence + financement + bien précis, ou achat raté récent)
  4-6  = motivation moyenne (intérêt réel mais sans urgence ni financement bouclé)
  1-3  = peu motivé (exploration, vague, pas de timeline)
Si aucun signal exploitable → 4 par défaut.`;

async function extractQualification(transcript) {
  const data = await callGroq(
    [
      { role: 'system', content: EXTRACTION_PROMPT },
      { role: 'user', content: String(transcript).slice(0, 4000) },
    ],
    { model: MODEL_8B, temperature: 0, max_tokens: 400, json: true, module: 'qualification' },
  );
  const raw = extractContent(data);
  if (!raw) throw new Error('Extraction Groq vide');
  const parsed = JSON.parse(raw);

  // Sanitize : ne garder que les valeurs valides
  const motivationRaw = Number(parsed.motivation_score);
  const motivation_score = Number.isFinite(motivationRaw)
    ? Math.min(10, Math.max(1, Math.round(motivationRaw)))
    : 4; // défaut neutre si Groq n'a pas fourni un score exploitable

  const fiche = {
    nom: typeof parsed.nom === 'string' && parsed.nom.trim() ? parsed.nom.trim() : null,
    budget_min: Number.isFinite(parsed.budget_min) ? Math.round(parsed.budget_min) : null,
    budget_max: Number.isFinite(parsed.budget_max) ? Math.round(parsed.budget_max) : null,
    type_bien: typeof parsed.type_bien === 'string' && parsed.type_bien.trim() ? parsed.type_bien.trim() : null,
    secteur: typeof parsed.secteur === 'string' && parsed.secteur.trim() ? parsed.secteur.trim() : null,
    maturite: VALID_MATURITE.includes(parsed.maturite) ? parsed.maturite : null,
    financement: typeof parsed.financement === 'string' && parsed.financement.trim() ? parsed.financement.trim() : null,
    frein: typeof parsed.frein === 'string' && parsed.frein.trim() ? parsed.frein.trim() : null,
    motivation_score,
  };

  // Score CHAUD/TIEDE/FROID dérivé UNIQUEMENT du motivation_score (1-10).
  // La maturité n'entre plus dans le scoring : un acquéreur en première recherche
  // mais très motivé (urgence + financement bouclé) doit pouvoir être CHAUD.
  let score;
  if (motivation_score >= 7) score = 'CHAUD';
  else if (motivation_score >= 4) score = 'TIEDE';
  else score = 'FROID';
  fiche.score = score;

  return fiche;
}

async function persistQualification(transcript, fiche, agent) {
  if (!supabase) throw new Error('Supabase non configuré');

  // INSERT acquereur — synchroniser les champs disponibles
  const acqPayload = {
    nom: fiche.nom,
    prix_ideal: fiche.budget_min,
    prix_max: fiche.budget_max,
    intention_score: SCORE_TO_INT[fiche.score],
    statut_suivi: MATURITE_TO_STATUT[fiche.maturite] || 'nouveau',
    dealbreakers: fiche.frein ? [fiche.frein] : [],
    verbatim_prix: transcript.slice(0, 2000),
    agent_id: agent.id || null,
  };

  const { data: acqData, error: acqErr } = await supabase
    .from('acquereurs')
    .insert(acqPayload)
    .select('id')
    .single();

  if (acqErr) throw new Error('INSERT acquereur: ' + acqErr.message);
  const acquereurId = acqData.id;

  // INSERT timeline_event avec la fiche complète dans ia_analyse
  const eventPayload = {
    type: 'qualification',
    acquereur_id: acquereurId,
    agent_id: agent.id || null,
    source: 'whatsapp',
    contenu: transcript.slice(0, 4000),
    ia_analyse: fiche,
    note: `Qualification ${fiche.score}${fiche.maturite ? ' (' + fiche.maturite + ')' : ''}`,
  };

  const { error: evErr } = await supabase.from('timeline_events').insert(eventPayload);
  if (evErr) {
    // Acquéreur créé mais event KO → log mais on continue (l'acquéreur existe)
    errorLog('qualification', { phase: 'timeline_insert', acquereurId, error: evErr.message });
    console.error('[QUALIF] ✗ timeline_event:', evErr.message);
  }

  return acquereurId;
}

function formatBudget(fiche) {
  const fmt = (n) => Math.round(n / 1000) + 'k€';
  if (fiche.budget_min && fiche.budget_max) return `${fmt(fiche.budget_min)}–${fmt(fiche.budget_max)}`;
  if (fiche.budget_max) return `≤ ${fmt(fiche.budget_max)}`;
  if (fiche.budget_min) return `≥ ${fmt(fiche.budget_min)}`;
  return null;
}

function formatReply(fiche) {
  const meta = [`Score : ${fiche.score}`];
  if (fiche.frein) meta.push(`Frein : ${fiche.frein}`);
  const budget = formatBudget(fiche);
  if (budget) meta.push(`Budget : ${budget}`);
  return `✅ ${fiche.nom || 'Acquéreur sans nom'} — ${meta.join(' | ')}`;
}

// Détecte une incompatibilité explicite : frein = budget insuffisant ou mauvais secteur.
function isIncompatible(fiche) {
  if (!fiche || !fiche.frein) return false;
  const f = String(fiche.frein).toLowerCase();
  return /budget.*(insuffisant|trop\s*(bas|faible|petit)|hors\s*budget)/.test(f)
    || /(insuffisant|trop\s*(bas|faible|petit)).*budget/.test(f)
    || /(mauvais|hors|pas\s+(le|du)\s+bon)\s*secteur/.test(f);
}

function formatBiensMatches(matches) {
  const all = [...(matches?.fort || []), ...(matches?.moyen || [])].slice(0, 3);
  if (all.length === 0) return '';
  const lines = all.map((m) => `• ${m.bien?.adresse || 'Sans adresse'} — ${m.score}%`);
  return '\n\nBiens compatibles :\n' + lines.join('\n');
}

async function suggestBiensIfIncompatible(fiche, acquereurId, agent) {
  if (!isIncompatible(fiche)) return '';
  try {
    const acqForMatch = {
      id: acquereurId,
      nom: fiche.nom,
      prix_ideal: fiche.budget_min,
      prix_max: fiche.budget_max,
      intention_score: SCORE_TO_INT[fiche.score],
      dealbreakers: fiche.frein ? [fiche.frein] : [],
      profil_social: {},
    };
    const matches = await findBiensForAcquereur(acqForMatch, agent?.id || null);
    return formatBiensMatches(matches);
  } catch (err) {
    errorLog('qualification', { phase: 'matcher', acquereurId, error: err.message });
    console.warn('[QUALIF] matcher:', err.message);
    return '';
  }
}

async function handleQualificationVocal(from, transcript) {
  if (!transcript || transcript.trim().length < 5) {
    await sendTextMessage(from, "Vocal trop court. Recommence /qualification.").catch(() => {});
    return;
  }

  const agent = await getAgentByPhone(from);

  let fiche;
  try {
    fiche = await extractQualification(transcript);
  } catch (err) {
    errorLog('qualification', { phase: 'extract', from, error: err.message });
    console.error('[QUALIF] ✗ extraction:', err.message);
    await sendTextMessage(from, "Extraction échouée. Recommence /qualification.").catch(() => {});
    return;
  }

  let acquereurId;
  try {
    acquereurId = await persistQualification(transcript, fiche, agent);
  } catch (err) {
    errorLog('qualification', { phase: 'persist', from, error: err.message });
    console.error('[QUALIF] ✗ persist:', err.message);
    await sendTextMessage(from, "Sauvegarde KO : " + err.message.slice(0, 100)).catch(() => {});
    return;
  }

  const suggestions = await suggestBiensIfIncompatible(fiche, acquereurId, agent);
  const reply = formatReply(fiche) + suggestions;
  console.log(`[QUALIF] ✓ ${fiche.nom || '?'} — ${fiche.score}${suggestions ? ' (+ biens suggérés)' : ''}`);
  await sendTextMessage(from, reply).catch(() => {});
}

module.exports = {
  extractQualification,
  persistQualification,
  formatReply,
  isIncompatible,
  formatBiensMatches,
  suggestBiensIfIncompatible,
  handleQualificationVocal,
  VALID_MATURITE,
  VALID_SCORE,
  SCORE_TO_INT,
};
