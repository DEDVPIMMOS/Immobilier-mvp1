/**
 * vocal-flow.js — Module Lead Vocal /lead
 *
 * Flow :
 *   Agent tape "/lead" → routes.js arme session.state='attente_lead_vocal'
 *                      + reply "OK envoie ton vocal de qualification du lead entrant."
 *   Agent envoie vocal → routes.js transcrit (Groq Whisper) → appelle handleLeadVocal(from, transcript)
 *   → extractLeadFromVocal (Groq 70b) → persistLead (merge intelligent) → runPostPersistPipeline
 *   → sendTextMessage(agent) confirmation détaillée
 *
 * Commande distincte de /qualification (acquéreurs déjà en base). /lead = nouveau contact entrant.
 */

const { sendTextMessage } = require('../whatsapp/client');
const { callGroq, extractContent } = require('../../shared/groq-client');
const { supabase } = require('../../shared/supabase');
const errorLog = require('../../shared/error-logger');
const { normalizePhone, VALID_PORTALS } = require('./parser');
const { scoreLead } = require('./scoring');
const { findBiensForAcquereur } = require('../matchmaker/matcher');
const { notifyAgentOfNewLead } = require('./notify-agent');

const EXTRACTION_PROMPT_VOCAL = `Tu extrais les informations d'un vocal d'un agent immobilier qui vient de raccrocher d'un appel entrant d'un prospect (portail SeLoger, LeBonCoin, Bienici ou autre).

Réponds UNIQUEMENT avec un JSON strict avec ces champs :
{
  "nom": string | null,
  "telephone": string | null,
  "portail_source": "SeLoger"|"LeBonCoin"|"Bienici"|"autre" | null,
  "bien_interesse": string | null,          // adresse ou référence mentionnée
  "budget_estime": number | null,            // en euros
  "nb_visites_deja": number | null,          // nombre de biens déjà visités
  "financement": "pret_accord"|"en_cours"|"pas_commence"|"cash"|null,
  "frein_principal": string | null,          // DPE, prix, travaux, quartier...
  "maturite": "decide"|"a_visite"|"exploration"|null,
  "notes_agent": string | null               // toute note libre de l'agent
}

RÈGLES ABSOLUES :
- Si une info N'EST PAS explicitement mentionnée → null. Jamais inventer.
- budget_estime : "480k" → 480000, "1,2M" → 1200000.
- financement : "pas commencé" / "rien fait" → "pas_commence" ; "en cours" / "simulation" → "en_cours" ; "accord" / "validé" → "pret_accord".
- maturite : "a visité X biens" / "déjà visité" → "a_visite" ; "prête à signer" / "décidé" → "decide" ; "commence à chercher" → "exploration".`;

async function extractLeadFromVocal(transcript) {
  const data = await callGroq(
    [
      { role: 'system', content: EXTRACTION_PROMPT_VOCAL },
      { role: 'user', content: String(transcript || '').slice(0, 6000) },
    ],
    { temperature: 0, max_tokens: 500, json: true, module: 'leads-vocal-parser' },
  );
  const raw = extractContent(data);
  if (!raw) throw new Error('Extraction Groq vide');
  const parsed = JSON.parse(raw);

  const portail = VALID_PORTALS.includes(parsed.portail_source) ? parsed.portail_source : null;
  const budget = Number.isFinite(parsed.budget_estime) ? Math.round(parsed.budget_estime) : null;
  const visites = Number.isFinite(parsed.nb_visites_deja) ? parsed.nb_visites_deja : null;

  return {
    nom: typeof parsed.nom === 'string' && parsed.nom.trim() ? parsed.nom.trim() : null,
    email: null,
    telephone: normalizePhone(parsed.telephone),
    portail_source: portail,
    bien_adresse: typeof parsed.bien_interesse === 'string' && parsed.bien_interesse.trim()
      ? parsed.bien_interesse.trim() : null,
    bien_reference: null,
    budget_estime: budget,
    nb_visites_deja: visites,
    financement: parsed.financement || null,
    frein_principal: typeof parsed.frein_principal === 'string' ? parsed.frein_principal.trim() || null : null,
    maturite: parsed.maturite || null,
    message: typeof parsed.notes_agent === 'string' ? parsed.notes_agent.trim().slice(0, 2000) : null,
  };
}

/**
 * Version vocal de persistLead : n'importe pas intake.js (évite circular).
 * Même logique merge (findExistingAcquereur + mergeAcquereur) que intake.js.
 */
async function persistVocalLead(fiche, transcript) {
  if (!supabase) throw new Error('Supabase non configuré');

  let existing = null;
  if (fiche.telephone || fiche.email) {
    const ors = [];
    if (fiche.email) ors.push(`email.eq.${fiche.email}`);
    if (fiche.telephone) ors.push(`telephone.eq.${fiche.telephone}`);
    const { data } = await supabase.from('acquereurs').select('id, nom, email, telephone').or(ors.join(',')).limit(1);
    existing = data?.[0] || null;
  }

  let acqId;
  const merged = !!existing;
  if (existing) {
    acqId = existing.id;
    const patch = {};
    if (fiche.nom) patch.nom = fiche.nom;
    if (fiche.telephone) patch.telephone = fiche.telephone;
    if (fiche.budget_estime) patch.prix_max = fiche.budget_estime;
    if (Object.keys(patch).length) await supabase.from('acquereurs').update(patch).eq('id', acqId);
  } else {
    const { data: acq, error } = await supabase.from('acquereurs').insert({
      nom: fiche.nom,
      telephone: fiche.telephone,
      prix_max: fiche.budget_estime,
      statut_suivi: 'nouveau',
      agent_id: null,
      verbatim_prix: fiche.message ? fiche.message.slice(0, 2000) : null,
    }).select('id').single();
    if (error) throw new Error('INSERT acquereur vocal: ' + error.message);
    acqId = acq.id;
  }

  const eventPayload = {
    type: 'lead_vocal',
    acquereur_id: acqId,
    agent_id: null,
    source: fiche.portail_source || 'vocal',
    contenu: String(transcript || '').slice(0, 4000),
    ia_analyse: { ...fiche, merged },
    note: merged
      ? `Lead vocal ${fiche.portail_source || ''} — dossier mis à jour (existait sous "${existing.nom || '?'}")`
      : `Lead vocal ${fiche.portail_source || ''}${fiche.bien_adresse ? ' — ' + fiche.bien_adresse : ''}`,
  };
  const { error: evErr } = await supabase.from('timeline_events').insert(eventPayload);
  if (evErr) errorLog.log('leads-vocal', new Error('timeline_event: ' + evErr.message));

  return { acquereur_id: acqId, merged, existing_nom: existing?.nom || null };
}

/**
 * Handler principal : appelé par routes.js quand session.state='attente_lead_vocal'.
 * @param {string} from       - numéro WhatsApp agent
 * @param {string} transcript - transcription vocal
 */
async function handleLeadVocal(from, transcript) {
  const t0 = Date.now();

  if (!transcript || transcript.trim().length < 20) {
    await sendTextMessage(from, "Vocal trop court pour extraire un lead. Recommence en donnant au moins le nom, le portail et le budget.").catch(() => {});
    return;
  }

  let fiche;
  try {
    fiche = await extractLeadFromVocal(transcript);
  } catch (err) {
    errorLog.log('leads-vocal', err);
    await sendTextMessage(from, "Extraction du vocal a échoué. Réessaie en parlant plus clairement.").catch(() => {});
    return;
  }

  let persist;
  try {
    persist = await persistVocalLead(fiche, transcript);
  } catch (err) {
    errorLog.log('leads-vocal', err);
    await sendTextMessage(from, "Création du lead en base a échoué.").catch(() => {});
    return;
  }

  let scoreInfo = null;
  let matches = { fort: [], moyen: [] };
  try { scoreInfo = scoreLead(fiche); } catch (_) {}
  try {
    const acqForMatch = {
      id: persist.acquereur_id,
      prix_max: fiche.budget_estime,
      prix_ideal: null,
      profil_social: {},
      dealbreakers: fiche.frein_principal ? [fiche.frein_principal] : [],
      intention_score: scoreInfo?.score ?? null,
    };
    matches = await findBiensForAcquereur(acqForMatch, null);
  } catch (err) { console.warn('[LEADS-VOCAL] matchmaker:', err.message); }

  try {
    await notifyAgentOfNewLead({ fiche, persist, scoreInfo, matches, canal: 'vocal' });
  } catch (err) { console.warn('[LEADS-VOCAL] notifyAgent:', err.message); }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[LEADS-VOCAL] ✓ ${persist.merged ? 'Merge' : 'Lead'} ${persist.acquereur_id} — ${fiche.nom || '?'} en ${elapsed}s`);
}

module.exports = { handleLeadVocal, extractLeadFromVocal };
