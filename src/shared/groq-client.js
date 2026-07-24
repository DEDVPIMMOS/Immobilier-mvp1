/** Centralized LLM client. Cascade du chemin 70b : Groq 70b -> Together 70b -> Groq 8b. Appels 8b explicites inchanges. */

const { groqFetch } = require('./helpers');
const errorLog = require('./error-logger');
const tracker = require('./api-tracker');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
// Together AI : API compatible OpenAI, MEME modele Llama 3.3 70b que Groq (sortie identique).
// Fallback du chemin 70b UNIQUEMENT, et seulement si TOGETHER_API_KEY est presente.
const TOGETHER_URL = 'https://api.together.xyz/v1/chat/completions';
const MODEL_70B = 'llama-3.3-70b-versatile';
const MODEL_TOGETHER_70B = 'meta-llama/Llama-3.3-70B-Instruct-Turbo';
const MODEL_8B = 'llama-3.1-8b-instant';
const TIMEOUT_70B = 15000;      // defaut des appels 8b explicites (inchange)
const TIMEOUT_CASCADE = 10000;  // 10s max par hop du chemin 70b (Groq puis Together) : failover rapide
const TIMEOUT_8B = 30000;
// Le 8b a un quota tokens/minute de 6000 (mesuré : max_tokens 8000 → HTTP 413 systématique).
// Sans ce cap, le fallback 70b→8b des appels à gros max_tokens (analyse 8000) échoue TOUJOURS.
// 2000 reste ≥ 2× la plus grosse sortie réelle (JSON d'analyse ~800 tokens).
const FALLBACK_8B_MAX_TOKENS = 2000;

/**
 * Une tentative provider (Groq ou Together), tous deux API OpenAI-compatible.
 * Reutilise groqFetch (AbortController + tracking) present dans le fichier. Ne leve jamais :
 * renvoie un resultat type pour que l'orchestration decide du hop suivant.
 * @returns {Promise<{ok:true, data:Object} | {ok:false, tag:string}>}
 */
async function runHop(url, key, model, timeoutMs, body) {
  try {
    const res = await groqFetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, ...body }),
    }, timeoutMs);
    if (!res.ok) {
      const tag = res.status === 429 ? '429' : (res.status >= 500 ? '5xx' : `http_${res.status}`);
      return { ok: false, tag };
    }
    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    const text = (msg?.content || '').trim();
    // Tool use : une reponse a `tool_calls` sans texte est VALIDE (l'agent a choisi un outil).
    const hasToolCalls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
    if (!text && !hasToolCalls) return { ok: false, tag: 'empty' };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, tag: err.name === 'AbortError' ? 'timeout' : (err.message || 'error') };
  }
}

/**
 * Call Groq with automatic 70b→8b fallback.
 * @param {Array} messages - Chat messages [{role, content}]
 * @param {Object} opts - { temperature, max_tokens, json, model, module, timeout, no8b, tools, tool_choice }
 *   no8b: true → le chemin 70b s'arrête après Together (jamais de repli 8b). Pour les tâches
 *   où une sortie 8b médiocre est PIRE que pas de sortie (ex. réécriture de brouillon prospect).
 *   tools: spec function-calling OpenAI (agent snapss). La cascade s'applique telle quelle :
 *   Llama 3.3 70b (Groq/Together) et 3.1 8b supportent tous les tools.
 * @returns {Promise<Object>} Parsed Groq response JSON
 */
async function callGroq(messages, opts = {}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_UNAVAILABLE: GROQ_API_KEY manquante');

  const moduleName = opts.module || 'unknown';
  const primaryModel = opts.model || MODEL_70B;
  const needsFallback = primaryModel === MODEL_70B;
  const baseBody = {
    messages,
    temperature: opts.temperature ?? 0.5,
    max_tokens: opts.max_tokens || 600,
    ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    ...(opts.tools ? { tools: opts.tools, tool_choice: opts.tool_choice || 'auto' } : {}),
  };
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  // === Chemin 8b explicite (routeur, extractIntent, qualification, intent, memory…) : INCHANGE. ===
  // Ces appels SONT deja le petit modele : ni cascade Together (qui ne sert pas le 8b et
  // changerait le modele), ni fallback 8b. Meme comportement qu'avant l'ajout de Together.
  if (!needsFallback) {
    const res = await groqFetch(GROQ_URL, {
      method: 'POST', headers,
      body: JSON.stringify({ model: primaryModel, ...baseBody }),
    }, opts.timeout || TIMEOUT_70B);
    if (res.ok) return res.json();
    throw new Error(`GROQ_UNAVAILABLE: ${primaryModel} HTTP ${res.status}`);
  }

  // === Chemin 70b : Groq 70b -> Together 70b -> Groq 8b -> LLM_UNAVAILABLE ===
  // Timeout resserre a 10s par hop (Groq puis Together) pour un failover rapide : un closer
  // qui dicte un CR ne doit jamais attendre 20-30s. Le 8b de dernier recours garde son timeout.
  const hopTimeout = Math.min(opts.timeout || TIMEOUT_70B, TIMEOUT_CASCADE);

  // Hop 1 : Groq 70b (principal).
  const g = await runHop(GROQ_URL, apiKey, MODEL_70B, hopTimeout, baseBody);
  if (g.ok) { console.log(`[groq-client] groq_ok [${moduleName}]`); return g.data; }
  console.warn(`[groq-client] groq_${g.tag} [${moduleName}]`);

  // Hop 2 : Together 70b (MEME Llama 3.3 70b, MEMES params -> sortie identique).
  // Pilote par TOGETHER_API_KEY : cle absente -> Together jamais appele, on tombe direct sur
  // le 8b (comportement historique preserve tant que la cle n'est pas sur Railway).
  const togetherKey = process.env.TOGETHER_API_KEY;
  if (togetherKey) {
    tracker.track('groq_fallback', { model_used: MODEL_TOGETHER_70B, reason: `groq_${g.tag}`, module: moduleName });
    const t = await runHop(TOGETHER_URL, togetherKey, MODEL_TOGETHER_70B, TIMEOUT_CASCADE, baseBody);
    if (t.ok) { console.log(`[groq-client] together_ok (apres groq_${g.tag}) [${moduleName}]`); return t.data; }
    console.warn(`[groq-client] together_fail (${t.tag}) [${moduleName}]`);
  }

  // Hop 3 : fallback 8b Groq EXISTANT (dernier recours, comportement inchange).
  const reason = `groq_${g.tag}${togetherKey ? '+together_fail' : ''}`;
  if (opts.no8b) {
    // Refus explicite du 8b (opts.no8b) : mieux vaut échouer proprement que sortir un texte 8b.
    console.warn(`[groq-client] no8b: pas de repli 8b [${moduleName}] (${reason})`);
    throw new Error(`LLM_UNAVAILABLE_NO8B: 70b indisponible (${reason}) et repli 8b refusé`);
  }
  console.warn(`[groq-client] fallback_8b (${reason}) [${moduleName}]`);
  tracker.track('groq_fallback', { model_used: MODEL_8B, reason, module: moduleName });
  try {
    const res2 = await groqFetch(GROQ_URL, {
      method: 'POST', headers,
      // max_tokens plafonné : au-delà du TPM 6000 du 8b, Groq renvoie 413 avant même
      // de traiter (le fallback des appels à 8000 était donc mort-né).
      body: JSON.stringify({ model: MODEL_8B, ...baseBody, max_tokens: Math.min(baseBody.max_tokens, FALLBACK_8B_MAX_TOKENS) }),
    }, TIMEOUT_8B);

    if (!res2.ok) throw new Error(`HTTP_${res2.status}`);
    const data2 = await res2.json();
    const text2 = (data2.choices?.[0]?.message?.content || '').trim();
    if (!text2) throw new Error('EMPTY_RESPONSE');
    console.log(`[groq-client] Fallback ${MODEL_8B} OK [${moduleName}]`);
    return data2;
  } catch (err2) {
    console.error(`[groq-client] llm_unavailable [${moduleName}]`);
    errorLog.log('groq-client', { message: `LLM_UNAVAILABLE: all providers failed [${moduleName}] — ${reason}, 8b: ${err2.message}` });
    throw new Error(`LLM_UNAVAILABLE: Groq 70b (${g.tag}) + Together (${togetherKey ? 'fail' : 'no_key'}) + Groq 8b (${err2.message})`);
  }
}

/**
 * Convenience: extract text content from Groq response
 */
function extractContent(groqResponse) {
  return (groqResponse.choices?.[0]?.message?.content || '').trim();
}

/** Message complet (content + tool_calls) — consommé par l'agent tool-use. */
function extractMessage(groqResponse) {
  return groqResponse.choices?.[0]?.message || null;
}

module.exports = { callGroq, extractContent, extractMessage, MODEL_70B, MODEL_8B };
