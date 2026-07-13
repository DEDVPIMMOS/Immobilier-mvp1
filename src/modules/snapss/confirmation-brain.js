/**
 * snapss/confirmation-brain.js — Interprete la reponse d'Arthur (texte OU vocal transcrit)
 * quand Immos attend une confirmation de lead (etat attente_confirmation_lead).
 * Classe l'intention (confirmer/corriger/choix/annuler/nouveau_cr/autre) et applique les
 * corrections a calls.analysis — enums valides via STATUTS (jamais de statut hors menu).
 * La note est mise a jour de facon DETERMINISTE (pas de reecriture LLM → zero invention).
 */

const { callGroq, extractContent } = require('../../shared/groq-client');
const { sanitizeForPrompt, extractFirstJSON } = require('../../shared/helpers');
const { STATUTS } = require('../calls/analyze');
const { supabase } = require('../../shared/supabase');
const errorLog = require('../../shared/error-logger');

const INTENTS = ['confirmer', 'corriger', 'choix', 'annuler', 'nouveau_cr', 'autre'];

function buildIntentPrompt(pending) {
  const now = new Date();
  const dateStr = now.toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const candidates = (pending.candidates || [])
    .map((c, i) => `${i + 1}. ${c.nom_entreprise}${c.nom_contact ? ` (${c.nom_contact})` : ''}`)
    .join('\n') || '(aucun)';

  return `Tu es l'assistant d'Arthur, commercial chez Snapss. Immos (l'agent) vient de proposer à Arthur une confirmation après l'analyse d'un de ses appels, et Arthur a répondu autre chose qu'un simple « oui », « non » ou numéro. Classe l'intention d'Arthur et extrais les corrections éventuelles.

Nous sommes le ${dateStr}.

CONTEXTE EN ATTENTE :
- Proposition : ${sanitizeForPrompt(pending.summary || '', 500)}
- Leads candidats :
${sanitizeForPrompt(candidates, 1000)}

Tu réponds UNIQUEMENT avec un objet JSON valide, sans texte autour :
{
  "intent": "confirmer" | "corriger" | "choix" | "annuler" | "nouveau_cr" | "autre",
  "choix_numero": <int|null>,
  "corrections": {
    "statut_detecte": <enum STATUTS|null>,
    "next_action_date": <string|null>,
    "rdv_texte": <string|null>,
    "note_complement": <string|null>
  } | null
}

INTENTIONS :
- "confirmer" : Arthur valide la proposition telle quelle, sans rien changer.
- "corriger" : Arthur corrige ou complète ce qu'Immos a compris (statut, date de RDV, détail). Ex. "je lui avais dit rendez-vous jeudi 19h30, donc c'est RDV_PRIS" → statut_detecte="RDV_PRIS", rdv_texte="jeudi 19h30", next_action_date en ISO8601 si déductible.
- "choix" : Arthur désigne un des candidats numérotés ("le 2", "c'est le premier") → choix_numero.
- "annuler" : Arthur ne veut rien lier / laisse tomber.
- "nouveau_cr" : le message est le compte-rendu COMPLET d'un NOUVEL appel (il raconte un appel, souvent avec un autre prospect) — pas une correction de la proposition en attente.
- "autre" : rien de tout ça (question, hors sujet).

STATUTS (valeurs machine) : ${STATUTS.join(', ')}. Règle de tri (la même que l'analyse) : RDV/démo calé avec jour + HEURE PRÉCISE → RDV_PRIS · rappel convenu ou RDV au jour seul SANS heure → APPELER · pas de réponse/messagerie (prospect pas eu en ligne) → NRP_1. Si Arthur impose explicitement un statut ("c'est RDV_PRIS"), prends-le tel quel.

RÈGLES : n'extrais QUE ce qu'Arthur dit explicitement ; n'invente JAMAIS de date ni d'heure ; si l'heure manque, rdv_texte sans heure ; valeur hors enum → null.
Doute entre "corriger" et "nouveau_cr" : si le message RACONTE un appel (déroulé, réactions du prospect, contexte nouveau — "je viens d'appeler…", "j'ai eu X au téléphone…"), c'est "nouveau_cr", même sans nom d'entreprise. Si le message RECTIFIE ou complète un détail précis de la proposition en attente ("en fait…", "je lui avais dit…", "non c'est plutôt…"), c'est "corriger".`;
}

/**
 * Interprete la reponse d'Arthur en contexte de confirmation.
 * @param {string} replyText - texte tape ou transcript du vocal
 * @param {Object} pending - session.pending_call ({ call_id, candidates, summary })
 * @returns {Promise<Object|null>} decision validee { intent, choix_numero, corrections } ou null si echec
 */
async function interpretConfirmationReply(replyText, pending) {
  const clean = sanitizeForPrompt(replyText || '', 4000);
  if (!clean) return null;

  try {
    const response = await callGroq(
      [
        { role: 'system', content: buildIntentPrompt(pending) },
        { role: 'user', content: clean },
      ],
      // max_tokens 2000 (pas 8000) — dérogation ASSUMÉE à la règle « MAX_TOKENS ≥ 8000 » :
      // la sortie est un petit JSON (~100-500 tokens même avec un long note_complement) et
      // Groq compte input+max_tokens contre le TPM 70b → 8000 réservait toute la fenêtre
      // (cf. calls/analyze.js pour la mesure du 2026-07-13). 2000 = large marge.
      { temperature: 0.1, max_tokens: 2000, json: true, module: 'snapss-confirmation', timeout: 30000 },
    );
    const jsonStr = extractFirstJSON(extractContent(response));
    if (!jsonStr) throw new Error('No JSON in response');
    const raw = JSON.parse(jsonStr);

    // Validation stricte : intent ferme, statut ∈ STATUTS sinon null, numero entier sinon null.
    const intent = INTENTS.includes(raw.intent) ? raw.intent : 'autre';
    const choixNum = Number.isInteger(raw.choix_numero) ? raw.choix_numero : null;
    const c = raw.corrections && typeof raw.corrections === 'object' ? raw.corrections : null;
    const cleanStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const corrections = c
      ? {
          statut_detecte: STATUTS.includes(c.statut_detecte) ? c.statut_detecte : null,
          next_action_date: cleanStr(c.next_action_date),
          rdv_texte: cleanStr(c.rdv_texte),
          note_complement: cleanStr(c.note_complement),
        }
      : null;

    console.log(`[snapss/confirmation] intent=${intent}${choixNum ? ` choix=${choixNum}` : ''}${corrections && corrections.statut_detecte ? ` statut=${corrections.statut_detecte}` : ''}`);
    return { intent, choix_numero: choixNum, corrections };
  } catch (err) {
    console.error('[snapss/confirmation] Interpretation failed:', err.message);
    errorLog.log('snapss-confirmation', err);
    return null;
  }
}

/**
 * Met a jour la note_fondateurs de facon deterministe. La note est desormais de la PROSE courte
 * (plus les blocs " · " historiques — encore geres pour les anciens calls) :
 * rdv_texte → remplace la phrase/le bloc RDV existant et ouvre la note ; note_complement → phrase en fin.
 */
const RDV_SEG_RE = /^(rdv|rendez[-\s]?vous|d[ée]mo)\b/i; // "RDV …", "Rendez-vous …", "Démo calée …"

function mergeNote(note, corrections) {
  const legacy = (note || '').includes(' · ');
  // On travaille en "segments" : blocs legacy, ou phrases pour la prose (coupées sur . ! ?).
  let parts = legacy
    ? (note || '').split(' · ').map((b) => b.trim()).filter(Boolean)
    : (note || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (corrections.rdv_texte) {
    parts = parts.flatMap((p) => {
      if (!RDV_SEG_RE.test(p)) return [p];
      if (legacy) return []; // bloc "RDV: …" → supprimé entier
      // Prose : ne perd pas l'info non-RDV collée après une virgule ("RDV jeudi 19h, veut fidéliser.")
      const virgule = p.indexOf(',');
      if (virgule === -1) return [];
      const reste = p.slice(virgule + 1).trim().replace(/^./, (c) => c.toUpperCase());
      return reste.length > 2 ? [/[.!?]$/.test(reste) ? reste : reste + '.'] : [];
    });
    parts.unshift(legacy ? `RDV: ${corrections.rdv_texte}` : `RDV ${corrections.rdv_texte}.`.replace(/\.\.$/, '.'));
  }
  if (corrections.note_complement) {
    const c = corrections.note_complement.trim();
    parts.push(legacy ? c : (/[.!?]$/.test(c) ? c : c + '.'));
  }
  // Prose : chaque phrase se termine par une ponctuation (pas de fusion "…59€ veut un recap").
  if (!legacy) parts = parts.map((p) => (/[.!?…]$/.test(p) ? p : p + '.'));
  return parts.join(legacy ? ' · ' : ' ');
}

/**
 * Applique les corrections validees a calls.analysis (statut, date, note).
 * @returns {Promise<Object|null>} analyse mise a jour, ou null si echec
 */
async function applyCorrections(callId, corrections) {
  if (!supabase) return null;
  const { data: call, error } = await supabase.from('calls').select('analysis').eq('id', callId).maybeSingle();
  if (error || !call) {
    console.error('[snapss/confirmation] Lecture analysis failed:', error ? error.message : 'call introuvable');
    return null;
  }

  const analysis = call.analysis && typeof call.analysis === 'object' ? { ...call.analysis } : {};
  if (corrections.statut_detecte) analysis.statut_detecte = corrections.statut_detecte;
  if (corrections.next_action_date) analysis.next_action_date = corrections.next_action_date;
  if (corrections.rdv_texte || corrections.note_complement) {
    analysis.note_fondateurs = mergeNote(analysis.note_fondateurs, corrections);
  }

  const { error: upErr } = await supabase
    .from('calls')
    .update({ analysis, updated_at: new Date().toISOString() })
    .eq('id', callId);
  if (upErr) {
    console.error('[snapss/confirmation] Ecriture analysis failed:', upErr.message);
    return null;
  }
  return analysis;
}

module.exports = { interpretConfirmationReply, applyCorrections, mergeNote };
