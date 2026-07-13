/**
 * snapss/closers.js — Résolution du closer : numéro WhatsApp → clé API Snapss + nom.
 *
 * Multi-tenant : chaque closer a SA clé API partenaire Snapss (périmètre = ses propres
 * leads côté API). Ce module lit la table `closers` (Supabase, via service-role) et
 * renvoie le contexte closer à faire circuler dans tout le pipeline (sync, trieur,
 * écritures CRM, signature). Les clés vivent EN BASE, JAMAIS en dur dans le code.
 *
 * Politique de résolution (Décision 3 — STRICT) :
 *   • numéro présent & actif        → { closer: {numero, apiKey, nom} }
 *   • numéro absent (table lue OK)   → { closer: null, reason: 'unknown' } → refus total
 *   • table INJOIGNABLE (erreur DB)  → repli d'URGENCE sur la clé env globale si présente
 *                                      ({ closer: {…env…}, emergency: true }), sinon 'unknown'.
 *
 * Le contexte closer se re-résout depuis `from` à CHAQUE message : la clé API n'est
 * jamais stockée en session (sessions_whatsapp.data en base) — elle reste confinée à
 * la table `closers` + la mémoire du process.
 */

const { supabase } = require('../../shared/supabase');

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 min — évite un SELECT par message
let _cache = new Map();             // numero → { res, at } (uniquement les résolutions OK)
let _testClosers = null;            // injecté par les tests → court-circuite la base

/** Clé du bucket de cache mémoire pour le repli d'urgence (clé env partagée). */
const ENV_BUCKET = '__env__';

/** Contexte closer construit depuis la clé env globale (repli d'urgence uniquement). */
function fromEnv() {
  const apiKey = process.env.SNAPSS_CRM_API_KEY;
  if (!apiKey) return null;
  return { numero: ENV_BUCKET, apiKey, nom: null };
}

/**
 * Résout le closer depuis son numéro WhatsApp (`msg.from`, chiffres sans « + »).
 * Ne lève JAMAIS. @returns {Promise<{closer: {numero,apiKey,nom}|null, reason?: string, emergency?: boolean}>}
 */
async function resolveCloser(from) {
  const numero = String(from || '').trim();
  if (!numero) return { closer: null, reason: 'unknown' };

  // Tests : table `closers` simulée en mémoire (aucun accès réseau/DB).
  if (_testClosers) {
    const c = _testClosers.get(numero);
    return c && c.actif !== false && c.snapss_api_key
      ? { closer: { numero, apiKey: c.snapss_api_key, nom: c.nom || null } }
      : { closer: null, reason: 'unknown' };
  }

  // Cache mémoire (TTL) — on ne cache QUE les résolutions OK : un numéro fraîchement
  // ajouté à la table est reconnu dès son prochain message (pas d'attente de 5 min).
  const hit = _cache.get(numero);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.res;

  if (!supabase) {
    // Pas de base configurée = table injoignable → repli d'urgence.
    const env = fromEnv();
    return env ? { closer: env, emergency: true } : { closer: null, reason: 'unknown' };
  }

  let data = null;
  let error = null;
  try {
    ({ data, error } = await supabase
      .from('closers')
      .select('numero_whatsapp, snapss_api_key, nom, actif')
      .eq('numero_whatsapp', numero)
      .maybeSingle());
  } catch (e) {
    error = e;
  }

  if (error) {
    // Table INJOIGNABLE (réseau/DB KO) → repli d'URGENCE sur la clé env (Décision 3).
    // NON caché : on retente la table au prochain message dès qu'elle revient.
    console.warn('[closers] table injoignable → repli clé env:', error.message || error);
    const env = fromEnv();
    return env ? { closer: env, emergency: true } : { closer: null, reason: 'unknown' };
  }

  if (data && data.actif !== false && data.snapss_api_key) {
    const res = { closer: { numero, apiKey: data.snapss_api_key, nom: data.nom || null } };
    _cache.set(numero, { res, at: Date.now() }); // cache uniquement les OK
    return res;
  }
  // Numéro absent OU inactif : refus strict (aucun lead, aucune écriture). NON caché.
  return { closer: null, reason: 'unknown' };
}

/**
 * Liste TOUS les closers actifs (pour les jobs périodiques : briefing matinal, rappel RDV).
 * Ne lève JAMAIS : table injoignable / Supabase absent → [] (aucun envoi plutôt qu'un crash).
 * @returns {Promise<Array<{numero:string, apiKey:string, nom:?string}>>}
 */
async function listActiveClosers() {
  if (_testClosers) {
    const out = [];
    for (const [numero, c] of _testClosers.entries()) {
      if (c && c.actif !== false && c.snapss_api_key) out.push({ numero: String(numero), apiKey: c.snapss_api_key, nom: c.nom || null });
    }
    return out;
  }
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.from('closers').select('numero_whatsapp, snapss_api_key, nom, actif');
    if (error) { console.warn('[closers] listActiveClosers KO:', error.message); return []; }
    return (data || [])
      .filter((c) => c && c.actif !== false && c.snapss_api_key)
      .map((c) => ({ numero: String(c.numero_whatsapp), apiKey: c.snapss_api_key, nom: c.nom || null }));
  } catch (e) {
    console.warn('[closers] listActiveClosers KO:', e.message);
    return [];
  }
}

/** Message unique « closer non reconnu » (Décision 3). */
const UNKNOWN_MSG =
  "⛔ Ton numéro n'est pas (encore) reconnu comme closer. Préviens l'admin pour être ajouté — aucun lead ni écriture tant que ce n'est pas fait.";

/** Vide le cache mémoire (à appeler après une modif de la table `closers`). */
function clearCache() { _cache = new Map(); }

/**
 * Tests : injecte une table `closers` simulée.
 * @param {Map<string, {snapss_api_key:string, nom?:string, actif?:boolean}>|null} map - null = réactive la base.
 */
function _setClosersForTest(map) { _testClosers = map; clearCache(); }

module.exports = { resolveCloser, listActiveClosers, UNKNOWN_MSG, clearCache, ENV_BUCKET, _setClosersForTest };
