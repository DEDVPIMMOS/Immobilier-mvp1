/**
 * utils/retry.js
 * Retry logic pour appels réseau avec backoff exponentiel
 * Version server.js (fait foi) — inclut détection Groq-spécifique
 */

/** Détecte si une erreur réseau est retry-able (ECONNRESET, ETIMEDOUT, AbortError, 429, 503). */
function isRetryableConnectionError(err) {
  const msg = (err && err.message) || '';
  const cause = err && err.cause;
  const code = (cause && cause.code) || (err && err.code);
  const status = err?.status || err?.statusCode || 0;
  // AbortError = timeout volontaire → retry
  if (err && err.name === 'AbortError') return true;
  // 429 Rate Limit ou 503 Service Unavailable de Groq/API
  if (status === 429 || status === 503) return true;
  if (msg.includes('429') || msg.includes('503') || msg.includes('rate_limit') || msg.includes('Rate limit') || msg.includes('Service Unavailable')) return true;
  // Erreurs réseau bas niveau
  return msg.includes('ECONNRESET') || msg.includes('Connection') ||
    code === 'ECONNRESET' || code === 'ETIMEDOUT';
}

/** Détecte les erreurs non-retryables : erreur client Groq (400 prompt invalide, 401 clé invalide). */
function isNonRetryableGroqError(err) {
  const msg = (err && err.message) || '';
  const status = err?.status || err?.statusCode || 0;
  if (status === 400 || status === 401) return true;
  if (/\b(400|401)\b/.test(msg) && (msg.includes('Groq') || msg.includes('invalid') || msg.includes('unauthorized'))) return true;
  return false;
}

/**
 * Exécute fn() jusqu'à maxAttempts fois en cas d'erreur réseau temporaire.
 * Backoff exponentiel : 2^i × 1000ms (1s, 2s, 4s) entre les tentatives.
 * Relance immédiatement si non retry-able (400, 401, erreur métier…).
 */
async function withRetry(fn, maxAttempts = 3) {
  let lastErr;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      // Ne jamais retry les erreurs client (prompt invalide, clé API invalide)
      if (isNonRetryableGroqError(err)) throw err;
      if (i < maxAttempts - 1 && isRetryableConnectionError(err)) {
        const waitMs = Math.pow(2, i) * 1000; // 1s, 2s, 4s
        console.warn(`[withRetry] tentative ${i + 1}/${maxAttempts} échouée, retry dans ${waitMs}ms — ${err.message}`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

module.exports = {
  withRetry,
  isRetryableConnectionError,
  isNonRetryableGroqError,
};
