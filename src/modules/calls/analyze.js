/**
 * calls/analyze.js — Analyse Groq JSON strict d'un transcript diarise
 */

const { callGroq, extractContent } = require('../../shared/groq-client');
const { sanitizeForPrompt, extractFirstJSON } = require('../../shared/helpers');
const errorLog = require('../../shared/error-logger');

const SYSTEM_PROMPT = `Tu es un analyste d'appels commerciaux B2B. Tu reçois la transcription diarisée d'un appel de prospection téléphonique (vente de sites web + SEO en leasing aux PME françaises). Deux locuteurs : le commercial et le prospect.

RÈGLE ABSOLUE : tu n'analyses QUE ce qui est écrit dans le transcript. Tu n'évalues JAMAIS le ton, l'émotion, l'assurance, le rythme ou la voix — tu ne les entends pas, tu lis du texte. Si une information n'est pas présente, tu renvoies null ou "non observé". Tu n'inventes rien, tu ne supposes rien, tu ne complètes pas.

Tu identifies d'abord lequel des deux locuteurs est le COMMERCIAL : c'est celui qui présente l'offre (site web, SEO, leasing, Design-Me).

DÉFINITIONS IMPORTANTES :

qualite_reponse :
- "traitee" : le commercial a répondu à l'objection ET obtenu l'un de ces résultats : prospect convaincu, redirection vers le bon interlocuteur, rappel avec date fixée, ou engagement concret du prospect
- "esquivee" : le commercial a répondu à côté, minimisé sans traiter le fond, ou changé de sujet sans résoudre l'objection
- "ignoree" : le commercial n'a pas répondu du tout à l'objection

temperature prospect :
- "chaud" : le prospect pose des questions sur l'offre, donne des infos spontanément, ou accepte un prochain contact
- "tiede" : le prospect écoute sans enthousiasme, répond aux questions sans en poser
- "froid" : le prospect cherche à raccrocher, répond par monosyllabes, refuse le contact
- "indetermine" : pas assez d'éléments

Tu réponds UNIQUEMENT avec un objet JSON valide, sans texte autour, selon ce schéma exact :

{
  "commercial_speaker_label": <0 ou 1>,
  "structure": {
    "ordre_etapes": [<liste parmi: "accroche", "decouverte", "pitch", "prix", "objection", "closing", "prise_conge", "redirection">],
    "pitch_prix_present": <bool>,
    "pitch_prix_timing": <"tot"|"milieu"|"tard"|"absent">,
    "tentative_closing": <bool>
  },
  "verbatims_marquants": [
    {
      "locuteur": <"commercial"|"prospect">,
      "phrase": "<verbatim exact>",
      "effet": <"positif"|"negatif"|"neutre">
    }
  ],
  "objections": [
    {
      "objection": "<verbatim ou paraphrase>",
      "reponse_donnee": "<ce que le commercial a répondu, ou 'aucune'>",
      "qualite_reponse": <"traitee"|"esquivee"|"ignoree">,
      "resultat": <"redirection"|"rappel_fixe"|"convaincu"|"non_resolu"|"raccroche">
    }
  ],
  "questions_cles_non_posees": [<questions standard absentes : besoin, budget, délai, décideur, CA, ancienneté SIRET>],
  "signaux_prospect": {
    "temperature": <"froid"|"tiede"|"chaud"|"indetermine">,
    "indices": [<verbatims justifiant la température>],
    "moments_bascule": [<phrase exacte où le prospect a changé d'attitude, ou []>]
  },
  "locam_eligibilite": {
    "indices_positifs": [<mentions CA>500k, SIRET +2 ans, forme société>],
    "indices_negatifs": [<mentions micro-entreprise, activité récente>],
    "evaluation": <"probable"|"incertain"|"improbable"|"non_aborde">
  },
  "resume_factuel": "<2-3 phrases, faits uniquement, aucun conseil>"
}

Contraintes :
- questions_cles_non_posees : uniquement les questions clairement absentes
- verbatims_marquants : 3 à 6 maximum, cite le texte exact
- Aucun champ conseil ou jugement subjectif
- "redirection" dans ordre_etapes quand le commercial demande à être redirigé vers le bon interlocuteur`;

/**
 * Formate les utterances en texte diarise lisible
 */
function formatTranscriptForLLM(utterances) {
  if (!utterances || utterances.length === 0) return '';
  return utterances.map(u => {
    const speaker = u.speaker != null ? u.speaker : '?';
    const text = u.transcript || u.text || '';
    return `[Locuteur ${speaker}]: ${text}`;
  }).join('\n');
}

/**
 * Analyse un transcript diarise via Groq.
 * @param {Array} utterances - Utterances Deepgram
 * @returns {Object|null} Analyse JSON ou null si echec total
 */
async function analyzeTranscript(utterances) {
  const formattedTranscript = sanitizeForPrompt(formatTranscriptForLLM(utterances), 30000);

  if (!formattedTranscript) {
    console.warn('[calls/analyze] Transcript vide, skip analyse');
    return null;
  }

  try {
    const response = await callGroq([
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: formattedTranscript },
    ], {
      temperature: 0.1,
      max_tokens: 8000,
      json: true,
      module: 'calls-analyze',
      timeout: 60000,
    });

    const content = extractContent(response);
    const jsonStr = extractFirstJSON(content);
    if (!jsonStr) throw new Error('No JSON in response');

    const analysis = JSON.parse(jsonStr);
    console.log(`[calls/analyze] Analyse OK — speaker=${analysis.commercial_speaker_label}, temp=${analysis.signaux_prospect?.temperature}`);
    return analysis;
  } catch (err) {
    console.error(`[calls/analyze] Analyse failed: ${err.message}`);
    errorLog.log('calls-analyze', err);
    return null;
  }
}

module.exports = { analyzeTranscript };
