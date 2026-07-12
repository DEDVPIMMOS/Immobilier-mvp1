/**
 * snapss/shortener.js — Raccourcisseur maison pour les liens wa.me du recap (trop longs
 * pour WhatsApp, qui n'affiche pas de texte cliquable masquant l'URL).
 *
 * createShortLink(wa.me) → insère { code, target_url } dans la table Supabase `short_links`
 * et renvoie une URL courte https://<base>/w/<code>. La route GET /w/:code (short-route.js)
 * résout le code en 302 vers le wa.me complet. TTL applicatif : 7 jours (filtré à la lecture).
 *
 * BEST-EFFORT : aucune fonction ne lève. Si Supabase est absent ou si la table n'existe pas
 * encore (migration 023 non passée), createShortLink renvoie null → l'appelant retombe sur
 * le lien wa.me complet. Le shortener s'active tout seul dès que la table existe.
 */

const crypto = require('crypto');
const { supabase } = require('../../shared/supabase');

const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans O/0/l/1/I (lisibilité)
const TTL_DAYS = 7;
const TTL_MS = TTL_DAYS * 24 * 3600 * 1000;
const DB_TIMEOUT_MS = 2500; // le shortener ne doit JAMAIS bloquer la génération du recap
// Cibles autorisées : uniquement des liens WhatsApp (défense anti open-redirect à l'écriture ET à la lecture).
const WA_RE = /^https:\/\/(wa\.me|api\.whatsapp\.com)\//i;

// Course contre un délai : si la requête Supabase traîne, on renvoie `fallback` (best-effort).
// Le timer n'est PAS unref : on veut qu'il se déclenche de façon déterministe (sinon, si rien
// d'autre ne tient l'event loop, il pourrait ne jamais tirer). Il est clearTimeout sur le happy path.
function withTimeout(promise, ms, fallback) {
  let timer;
  const guard = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).then((v) => { clearTimeout(timer); return v; }), guard]);
}

/** Code aléatoire de `len` caractères alphanumériques (crypto, distribution non biaisée par rejet). */
function genCode(len) {
  let out = '';
  while (out.length < len) {
    const b = crypto.randomBytes(len * 2);
    for (let i = 0; i < b.length && out.length < len; i++) {
      if (b[i] < 256 - (256 % ALPHABET.length)) out += ALPHABET[b[i] % ALPHABET.length]; // rejet du reliquat → uniforme
    }
  }
  return out;
}

/** Base publique des liens courts (Railway prod par défaut ; surchargée par PUBLIC_BASE_URL). */
function baseUrl() {
  const b = process.env.PUBLIC_BASE_URL || 'https://immobilier-mvp2-production-production.up.railway.app';
  return String(b).replace(/\/+$/, '');
}

/**
 * Crée un lien court pour une URL cible (wa.me pré-rempli). Ne lève jamais.
 * @returns {Promise<string|null>} URL courte complète (https://…/w/<code>) ou null si indispo/échec
 */
async function createShortLink(targetUrl) {
  if (!supabase || !targetUrl || typeof targetUrl !== 'string') return null;
  if (!WA_RE.test(targetUrl)) { console.warn('[shortener] cible non-wa.me refusée (anti open-redirect)'); return null; }
  for (let attempt = 0; attempt < 5; attempt++) {
    const len = attempt < 3 ? 6 : 7; // 6 chars (57^6 ≈ 3.4e10) ; on passe à 7 si collisions répétées
    const code = genCode(len);
    const res = await withTimeout(
      supabase.from('short_links').insert({ code, target_url: targetUrl }),
      DB_TIMEOUT_MS,
      { error: { code: 'TIMEOUT', message: 'insert timeout' } },
    );
    const error = res && res.error;
    if (!error) return `${baseUrl()}/w/${code}`;
    if (error.code === '23505') continue; // unique_violation → nouveau code
    console.warn('[shortener] createShortLink KO (dégrade sur lien complet):', error.message);
    return null; // table absente (42P01), timeout, ou autre erreur → dégradation propre
  }
  console.warn('[shortener] createShortLink: 5 collisions d\'affilée, abandon');
  return null;
}

/**
 * Résout un code en URL cible s'il existe et n'a pas plus de 7 jours. Ne lève jamais.
 * @returns {Promise<string|null>}
 */
async function resolveShortLink(code) {
  if (!supabase || !code || !/^[A-Za-z0-9]{4,7}$/.test(code)) return null;
  try {
    const res = await withTimeout(
      supabase.from('short_links').select('target_url, created_at').eq('code', code).maybeSingle(),
      DB_TIMEOUT_MS,
      { data: null, error: { code: 'TIMEOUT' } },
    );
    const { data, error } = res;
    if (error || !data || !data.target_url) return null;
    if (Date.now() - new Date(data.created_at).getTime() > TTL_MS) return null; // expiré
    if (!WA_RE.test(data.target_url)) return null; // défense : ne résout QUE du wa.me
    return data.target_url;
  } catch (e) {
    console.warn('[shortener] resolveShortLink KO:', e.message);
    return null;
  }
}

module.exports = { createShortLink, resolveShortLink, baseUrl, genCode, TTL_DAYS, WA_RE };
