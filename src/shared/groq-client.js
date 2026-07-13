/** Centralized Groq LLM client with 70b→8b fallback */

const { groqFetch } = require('./helpers');
const errorLog = require('./error-logger');
const tracker = require('./api-tracker');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL_70B = 'llama-3.3-70b-versatile';
const MODEL_8B = 'llama-3.1-8b-instant';
const TIMEOUT_70B = 15000;
const TIMEOUT_8B = 30000;
// Le 8b a un quota tokens/minute de 6000 (mesuré : max_tokens 8000 → HTTP 413 systématique).
// Sans ce cap, le fallback 70b→8b des appels à gros max_tokens (analyse 8000) échoue TOUJOURS.
// 2000 reste ≥ 2× la plus grosse sortie réelle (JSON d'analyse ~800 tokens).
const FALLBACK_8B_MAX_TOKENS = 2000;

/**
 * Call Groq with automatic 70b→8b fallback.
 * @param {Array} messages - Chat messages [{role, content}]
 * @param {Object} opts - { temperature, max_tokens, json, model, module, timeout }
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
  };
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  // --- Attempt 1: primary model ---
  try {
    const res = await groqFetch(GROQ_URL, {
      method: 'POST', headers,
      body: JSON.stringify({ model: primaryModel, ...baseBody }),
    }, opts.timeout || TIMEOUT_70B);

    if (res.ok) {
      const data = await res.json();
      const text = (data.choices?.[0]?.message?.content || '').trim();
      if (!text && needsFallback) throw new Error('EMPTY_RESPONSE');
      return data;
    }

    const status = res.status;
    // 5xx ET 429 (rate limit) → fallback : les quotas tokens/minute Groq sont PAR MODÈLE,
    // un 70b saturé n'implique pas un 8b saturé. Les autres 4xx (400, 401, 413…) = erreur
    // client, le fallback échouerait pareil → pas de retry.
    if (needsFallback && (status >= 500 || status === 429)) {
      throw new Error(`HTTP_${status}`);
    }
    throw new Error(`GROQ_UNAVAILABLE: ${primaryModel} HTTP ${status}`);
  } catch (err) {
    if (!needsFallback || err.message.startsWith('GROQ_UNAVAILABLE')) throw err;

    const reason = err.name === 'AbortError' ? 'timeout_15s' : err.message;
    console.warn(`[groq-client] ${primaryModel} failed (${reason}), fallback → ${MODEL_8B} [${moduleName}]`);
    tracker.track('groq_fallback', { model_used: MODEL_8B, reason, module: moduleName });

    // --- Attempt 2: fallback 8b ---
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
      errorLog.log('groq-client', { message: `GROQ_UNAVAILABLE: both models failed [${moduleName}] — 70b: ${reason}, 8b: ${err2.message}` });
      throw new Error(`GROQ_UNAVAILABLE: ${MODEL_70B} (${reason}) + ${MODEL_8B} (${err2.message})`);
    }
  }
}

/**
 * Convenience: extract text content from Groq response
 */
function extractContent(groqResponse) {
  return (groqResponse.choices?.[0]?.message?.content || '').trim();
}

module.exports = { callGroq, extractContent, MODEL_70B, MODEL_8B };
