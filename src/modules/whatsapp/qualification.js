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
  "frein": string | null               // un seul frein principal ; si plusieurs, le plus bloquant
}

RÈGLES ABSOLUES :
- Si une info N'EST PAS explicitement mentionnée dans le vocal → null. Jamais inventer.
- Pas de paraphrase, pas d'interprétation : copie ce que l'agent dit.
- Budgets : convertir "500K" → 500000, "1,2M" → 1200000, "deux cent cinquante mille" → 250000.
- maturite : "il a fait une offre" / "offre déposée" → offre_faite ; "il a visité" / "deuxième visite" → a_visite ; "première recherche" / "vient de commencer" → premiere_recherche.
- Si la phrase dit "pas de budget précis" → budget_min ET budget_max = null.`;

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
  const fiche = {
    nom: typeof parsed.nom === 'string' && parsed.nom.trim() ? parsed.nom.trim() : null,
    budget_min: Number.isFinite(parsed.budget_min) ? Math.round(parsed.budget_min) : null,
    budget_max: Number.isFinite(parsed.budget_max) ? Math.round(parsed.budget_max) : null,
    type_bien: typeof parsed.type_bien === 'string' && parsed.type_bien.trim() ? parsed.type_bien.trim() : null,
    secteur: typeof parsed.secteur === 'string' && parsed.secteur.trim() ? parsed.secteur.trim() : null,
    maturite: VALID_MATURITE.includes(parsed.maturite) ? parsed.maturite : null,
    financement: typeof parsed.financement === 'string' && parsed.financement.trim() ? parsed.financement.trim() : null,
    frein: typeof parsed.frein === 'string' && parsed.frein.trim() ? parsed.frein.trim() : null,
  };

  // Score : CHAUD si offre_faite, sinon Groq peut décider TIEDE/FROID via signaux,
  // mais comme on ne lui demande pas le score on l'infère : maturite=a_visite → TIEDE, premiere_recherche → FROID
  let score;
  if (fiche.maturite === 'offre_faite') score = 'CHAUD';
  else if (fiche.maturite === 'a_visite') score = 'TIEDE';
  else if (fiche.maturite === 'premiere_recherche') score = 'FROID';
  else score = 'FROID'; // défaut conservateur si maturité absente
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
