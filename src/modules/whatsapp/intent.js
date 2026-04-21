/**
 * intent.js — Pré-filtre d'intention WhatsApp (3 couches)
 *
 * Court-circuite le pipeline 8-classes (state-handler → intent-classifier → intent-router)
 * uniquement pour les cas évidents. Si rien ne match clairement, retourne false → caller
 * délègue à handleTextMessage (pipeline existant).
 *
 *   1. Règles déterministes regex   → CRM | SEARCH | COMMAND | null
 *   2. Si null → LLM Groq 8b JSON   → CRM | SEARCH | CHAT
 *   3. Si LLM throw → CHAT (fallback)
 */

const { handleDossierQuery } = require('./query');
const { detectAndHandleCommand } = require('./commands');
const { handleGeneralQuestion } = require('./assistant');
const { callGroq, extractContent, MODEL_8B } = require('../../shared/groq-client');

const RULES = {
  CRM: [
    /\b(?:parle[- ]moi de|fais[- ]moi un (?:point|topo|r[ée]sum[ée]) sur|le dossier (?:de |du )|o[uù] en est|comment (?:va|avance)|des nouvelles de|que sais[- ]tu sur|tu connais|infos? sur)\s+\w+/i,
    /\b(?:l['']?acqu[ée]reur|le client|le dossier)\s+\w+/i,
    // Matching acquéreurs × bien — doivent atteindre handleDossierQuery pour détecter l'adresse réelle en DB.
    // Sinon la LLM 8b peut router vers SEARCH/CHAT → Tavily → généralités sociologiques inventées.
    /\bquels?\s+acqu[ée]reurs?\s+(?:pour|sur|sont)\b/i,
    /\bqui\s+(?:pourrait|serait|seraient)\s+(?:[êe]tre\s+)?int[ée]ress[ée]s?\s+par\b/i,
    /^\s*matchs?\s+(?:pour|sur)\b/i,
    /\bacqu[ée]reurs?\s+(?:pour|sur)\s+(?:le\s+bien\s+|la\s+|le\s+)?/i,
    // Matching acquéreurs ↔ bien — doit passer avant SEARCH/LLM
    /\bquels?\s+acqu[eé]r[eé]urs?\s+(?:pour|sur)\b/i,
    /\b(?:pour|sur)\s+(?:rue|avenue|boulevard|villa|impasse)\s+\S+/i,
  ],
  SEARCH: [
    /\b(?:m[ée]t[ée]o|temp[ée]rature|pluie|soleil|degr[ée]s?)\b/i,
    /\bil (?:fait|fera|faisait) (?:combien|beau|chaud|froid|bon|moche|gris)\b/i,
    /\bfait[- ]il (?:beau|chaud|froid|bon)\b/i,
    /\b(?:taux d'emprunt|taux immobilier|taux d'usure|prix m2|prix au m[²2])\b/i,
    /\b(?:bourse|bitcoin|cours du|cac\s*40)\b/i,
    /\b(?:actualit[ée]s?|news|info du jour)\b/i,
    /\bc'est quoi (?:le |la |l['']|un |une )[a-zà-ÿ]+/i,
    /\bd[ée]finition (?:de |du |d['']?)/i,
  ],
  COMMAND: [
    /\b(?:programme|planifie|pr[eé]vois|cale|organise)\b.*\b(?:visite|rdv|rendez[- ]vous|contre[- ]visite)\b/i,
    /\b(?:envoie|transf[eè]re|partage|transmets)\b.*\b(?:cr|compte[- ]rendu|rapport)\b/i,
    /\b(?:offre|proposition|n[eé]go)\b.*\d[\d\s.,]*\s*[€ke]/i,
    /\bmarque[- ]?(?:le|la)?\s+\w+\s+(?:comme\s+)?(?:perdu|abandonn[ée]?)/i,
    /\b(?:rappelle|recontacte|relance)\s+\w+\s+(?:dans|le|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)/i,
  ],
};

function classifyByRules(text) {
  for (const [intent, patterns] of Object.entries(RULES)) {
    for (const p of patterns) {
      if (p.test(text)) return intent;
    }
  }
  return null;
}

const LLM_SYSTEM = `Tu classes un message WhatsApp d'un agent immobilier en 3 catégories :
- CRM : question sur un/des acquéreur(s), dossier(s), client(s), ou MATCHING acquéreurs × bien. Exemples CRM : "où en est Martin", "parle-moi de Dupont", "quels acquéreurs pour rue Daguerre", "qui serait intéressé par le 12 Rivoli", "matchs pour la villa Montmartre". Toute question qui porte sur QUI est dans la base CRM = CRM.
- SEARCH : question factuelle EXTERNE à la base (météo, taux du marché, lois, actualités, définition). Jamais un nom de personne ni d'adresse.
- CHAT : tout le reste (salutations, dictée CR, conversation, ambigu).

RÈGLE ABSOLUE : si le message mentionne une adresse (rue, avenue, boulevard, numéro) + "acquéreurs" ou "intéressé" ou "matchs" → TOUJOURS CRM, jamais SEARCH.

Réponds UNIQUEMENT avec un JSON : { "intent": "CRM" | "SEARCH" | "CHAT" }`;

async function classifyByLLM(text) {
  const data = await callGroq(
    [
      { role: 'system', content: LLM_SYSTEM },
      { role: 'user', content: String(text).slice(0, 1000) },
    ],
    { model: MODEL_8B, temperature: 0.1, max_tokens: 30, json: true, module: 'intent-prefilter' },
  );
  const raw = extractContent(data);
  if (!raw) return 'CHAT';
  const parsed = JSON.parse(raw);
  const valid = ['CRM', 'SEARCH', 'CHAT'];
  return valid.includes(parsed.intent) ? parsed.intent : 'CHAT';
}

async function classify(text) {
  const ruled = classifyByRules(text);
  if (ruled) return ruled;
  try {
    return await classifyByLLM(text);
  } catch (err) {
    console.warn('[INTENT.PRE] LLM échoué, fallback CHAT:', err.message);
    return 'CHAT';
  }
}

/**
 * Tente de router via le pré-filtre. Retourne true si handled, false si caller doit fallback.
 */
async function tryHandleByRules(from, text) {
  const intent = await classify(text);
  console.log(`[INTENT.PRE] from:${from} intent:${intent}`);

  if (intent === 'CHAT') return false;

  try {
    if (intent === 'CRM') {
      const result = await handleDossierQuery(from, text);
      // handleDossierQuery envoie une réponse même quand acquéreur non trouvé
      // on considère toujours géré pour éviter la double-réponse
      return true;
    }
    if (intent === 'SEARCH') {
      const { getSession } = require('./flows');
      const session = await getSession(from);
      await handleGeneralQuestion(from, text, session);
      return true;
    }
    if (intent === 'COMMAND') {
      const handled = await detectAndHandleCommand(from, text);
      // si commands.js ne reconnaît pas finalement → fallback pipeline
      return !!handled;
    }
  } catch (err) {
    console.error(`[INTENT.PRE] handler ${intent} error:`, err.message);
    return false;
  }
  return false;
}

module.exports = { classify, classifyByRules, tryHandleByRules };
