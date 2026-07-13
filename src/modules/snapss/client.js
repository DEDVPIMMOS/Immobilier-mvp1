/**
 * snapss/client.js — Client API Partenaire Snapss (LECTURE SEULE pour l'instant).
 * Base URL + clé lues depuis env (SNAPSS_CRM_BASE_URL, SNAPSS_CRM_API_KEY), jamais en dur.
 * Auth: header Authorization: Bearer. Gère 401/404/429 (rate limit 60/min).
 * Voir CONTEXT.md §4.
 */

const errorLog = require('../../shared/error-logger');

const DEFAULT_TIMEOUT_MS = 30000;
// Rate limit Snapss = 60 req/min/clé. On espace les appels d'au moins 1,1 s
// pour rester sous le seuil même en boucle (brief matinal, sync).
const MIN_INTERVAL_MS = 1100;
const RETRY_429_BACKOFF_MS = 3000;

let _lastCallAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getConfig() {
  const baseUrl = process.env.SNAPSS_CRM_BASE_URL;
  const apiKey = process.env.SNAPSS_CRM_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new Error('SNAPSS_UNAVAILABLE: SNAPSS_CRM_BASE_URL ou SNAPSS_CRM_API_KEY manquante');
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey };
}

/**
 * GET authentifié sur l'API Snapss avec espacement anti-rate-limit + 1 retry sur 429.
 * @param {string} path - ex. '/leads'
 * @param {Object} [opts] - { timeout }
 * @returns {Promise<any>} JSON parsé
 */
async function snapssGet(path, opts = {}) {
  const { baseUrl, apiKey } = getConfig();
  const url = `${baseUrl}${path}`;

  // Espacement minimal entre deux appels (rate limit 60/min).
  const since = Date.now() - _lastCallAt;
  if (since < MIN_INTERVAL_MS) await sleep(MIN_INTERVAL_MS - since);

  const doFetch = async () => {
    _lastCallAt = Date.now();
    return fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeout || DEFAULT_TIMEOUT_MS),
    });
  };

  let res = await doFetch();

  // 429 = rate limit : un seul backoff puis retry.
  if (res.status === 429) {
    console.warn(`[snapss/client] 429 rate limit sur ${path} — backoff ${RETRY_429_BACKOFF_MS}ms`);
    await sleep(RETRY_429_BACKOFF_MS);
    res = await doFetch();
  }

  if (res.status === 401) {
    const err = new Error('SNAPSS_AUTH_401: clé API invalide ou révoquée');
    err.status = 401;
    errorLog.log('snapss-client', err);
    throw err;
  }
  if (res.status === 404) {
    const err = new Error(`SNAPSS_NOT_FOUND_404: ${path} absent ou hors périmètre`);
    err.status = 404;
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('SNAPSS_RATE_LIMIT_429: rate limit toujours actif après backoff');
    err.status = 429;
    errorLog.log('snapss-client', err);
    throw err;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`SNAPSS_HTTP_${res.status}: ${body.slice(0, 200)}`);
    err.status = res.status;
    errorLog.log('snapss-client', err);
    throw err;
  }

  return res.json();
}

/**
 * GET /leads — pipeline complet des leads de l'affilié.
 * @returns {Promise<Array>} array de leads (cf. CONTEXT §4 "Forme des réponses")
 */
async function getLeads() {
  const data = await snapssGet('/leads');
  if (!Array.isArray(data)) {
    throw new Error('SNAPSS_BAD_SHAPE: GET /leads n\'a pas renvoyé un array');
  }
  return data;
}

/**
 * Envoi authentifié (PATCH/POST) avec espacement anti-rate-limit + 1 retry 429.
 * Ne lève JAMAIS : renvoie { ok, status, error? }. Gère 401/404/429/400 sans crash.
 */
async function snapssWrite(method, path, body) {
  let config;
  try { config = getConfig(); }
  catch (err) { errorLog.log('snapss-client', err); return { ok: false, status: 0, error: err.message }; }

  const url = `${config.baseUrl}${path}`;
  const since = Date.now() - _lastCallAt;
  if (since < MIN_INTERVAL_MS) await sleep(MIN_INTERVAL_MS - since);

  const doFetch = async () => {
    _lastCallAt = Date.now();
    return fetch(url, {
      method,
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  };

  let res;
  try {
    res = await doFetch();
    if (res.status === 429) {
      console.warn(`[snapss/client] 429 sur ${method} ${path} — backoff ${RETRY_429_BACKOFF_MS}ms`);
      await sleep(RETRY_429_BACKOFF_MS);
      res = await doFetch();
    }
  } catch (err) {
    errorLog.log('snapss-client', err);
    return { ok: false, status: 0, error: `NETWORK: ${err.message}` };
  }

  if (res.ok) return { ok: true, status: res.status };

  const text = await res.text().catch(() => '');
  const error = `SNAPSS_HTTP_${res.status}: ${text.slice(0, 200)}`;
  if (res.status === 401 || res.status === 429) {
    errorLog.log('snapss-client', Object.assign(new Error(error), { status: res.status }));
  }
  console.warn(`[snapss/client] ${method} ${path} → ${res.status}`);
  return { ok: false, status: res.status, error };
}

/**
 * Nom du closer via GET /me — jamais de nom en dur. Cache 1 h.
 * ⚠️ LIMITE CONNUE (multi-closer) : une seule clé API pour tout le système → /me renvoie
 * le COMPTE affilié (relevé 2026-07-13 : "Arthur"), identique quel que soit le numéro
 * WhatsApp qui écrit. Identité par closer = TBD (clé par closer ou mapping numéro→nom).
 */
let _closerCache = { nom: null, expiry: 0 };
async function getCloserName() {
  if (_closerCache.nom && Date.now() < _closerCache.expiry) return _closerCache.nom;
  const me = await snapssGet('/me');
  const nom = (me && (me.nom || me.name || me.fullName || (me.user && me.user.nom))) || null;
  if (!nom) throw new Error('SNAPSS_NO_CLOSER: GET /me sans nom exploitable');
  _closerCache = { nom: String(nom).trim(), expiry: Date.now() + 3600000 };
  return _closerCache.nom;
}

/** PATCH /leads/:snapssId/status — corps { statut }. snapss_id (jamais l'id interne). */
async function patchLeadStatus(snapssId, statut) {
  return snapssWrite('PATCH', `/leads/${encodeURIComponent(snapssId)}/status`, { statut });
}

/** POST /leads/:snapssId/note — corps { note }. snapss_id (jamais l'id interne). */
async function postLeadNote(snapssId, note) {
  return snapssWrite('POST', `/leads/${encodeURIComponent(snapssId)}/note`, { note });
}

module.exports = { getLeads, snapssGet, patchLeadStatus, postLeadNote, getCloserName };
