/**
 * helpers.js
 * Utilitaires partagés entre routes et services
 */

/**
 * Extrait le premier objet JSON complet d'une chaîne en comptant les accolades.
 */
function extractFirstJSON(str) {
  if (!str || typeof str !== 'string') return null;
  const start = str.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return str.slice(start, i + 1);
    }
  }
  const m = str.match(/\{[\s\S]*\}/);
  return m ? m[0] : null;
}

/**
 * Sanitize inputs utilisateur avant injection dans les prompts LLM
 */
function sanitizeForPrompt(str, maxLen) {
  if (!str) return '';
  return String(str)
    .slice(0, maxLen || 10000)
    .replace(/ignore\s+(tes|les|previous|all|above)\s+instruction/gi, '[...]')
    .replace(/système\s*:/gi, 'système :')
    .replace(/system\s*:/gi, '[système]')
    .replace(/<\|.*?\|>/g, '')
    .replace(/\[INST\]|\[\/INST\]/g, '')
    .replace(/<<SYS>>|<\/SYS>/g, '')
    .trim();
}

/**
 * Wrapper Groq fetch avec timeout 120s par défaut + tracking tokens
 */
function groqFetch(url, options, timeoutMs) {
  timeoutMs = timeoutMs || 120000;
  var ctrl = new AbortController();
  var timer = setTimeout(function() { ctrl.abort(); }, timeoutMs);
  var signal = ctrl.signal;
  if (options.signal) {
    var callerSignal = options.signal;
    callerSignal.addEventListener('abort', function() { ctrl.abort(); });
  }
  return fetch(url, Object.assign({}, options, { signal: signal }))
    .then(function(res) {
      // Track Groq usage after successful response (clone to allow re-read)
      if (res.ok) {
        try {
          var tracker = require('./api-tracker');
          var cloned = res.clone();
          cloned.json().then(function(data) {
            var u = data.usage;
            if (u) tracker.track('groq', { tokens_in: u.prompt_tokens || 0, tokens_out: u.completion_tokens || 0 });
            else tracker.track('groq', {});
          }).catch(function() {});
        } catch (_) {}
      }
      return res;
    })
    .finally(function() { clearTimeout(timer); });
}

function isValidUUID(s) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

function mergeLists(existing, incoming) {
  const a = Array.isArray(existing) ? existing : [];
  const b = Array.isArray(incoming) ? incoming : [];
  return [...a, ...b];
}

module.exports = {
  extractFirstJSON,
  sanitizeForPrompt,
  groqFetch,
  isValidUUID,
  mergeLists,
};
