/**
 * snapss/sync.js — Synchro SNAPSS API → table `prospects` (Supabase ImmOS)
 *
 * Seul export public : syncLeads() — appelé par assistant.js avant chaque réponse.
 * LECTURE SNAPSS + ÉCRITURE Supabase uniquement (prospects), jamais de PATCH/POST vers SNAPSS.
 *
 * Mapping : snapss_id = clé de dédup (UPSERT ON CONFLICT snapss_id).
 * Les champs locaux (frustrations si enrichis manuellement, rdv_datetime dicté, updated_at
 * auto) ne sont pas écrasés par des valeurs null — on n'envoi que les colonnes disponibles
 * dans la réponse.
 *
 * Token : SNAPSS_TOKEN dans .env (JWT affilié, ~7j — régénérer sur le portail affilié si 401).
 * Base URL : SNAPSS_CRM_BASE_URL dans .env (ex: https://cms-api.snapss.io/snapss-crm/api/partner/v1)
 */

'use strict';

const { supabase } = require('../../shared/supabase');
const { toE164 } = require('./phone');

const BASE_URL = (process.env.SNAPSS_CRM_BASE_URL || '').replace(/\/+$/, '');
const LEADS_PATH = '/leads';
const FETCH_TIMEOUT_MS = 25_000;
const UPSERT_CHUNK = 300;
// "Local récent gagne" : un statut écrit localement il y a moins de ça n'est pas écrasé par la resync.
const PROTECT_RECENT_MIN = 30;
const PROTECT_RECENT_MS = PROTECT_RECENT_MIN * 60 * 1000;

class SnapssAuthError extends Error {
  constructor(msg) { super(msg); this.name = 'SnapssAuthError'; }
}

// Snapshot des snapss_id renvoyés par la dernière synchro réussie, PAR CLOSER.
// La table `prospects` est PARTAGÉE entre les closers (chaque clé API n'apporte que
// SES leads, mais tout atterrit dans la même table). Ce Set par closer est le SEUL
// périmètre fiable "les leads de CE closer". Bucket = numéro WhatsApp du closer
// (ou '__env__' pour le repli mono-closer/urgence).
const ENV_BUCKET = '__env__';
const liveIdsByBucket = new Map(); // bucket → Set<snapss_id>
const liveAtByBucket = new Map();  // bucket → timestamp ms

function bucketOf(closer) { return (closer && closer.numero) || ENV_BUCKET; }

/**
 * Snapshot "leads live" d'un closer.
 * @param {string} [bucket] - numéro du closer (défaut '__env__').
 * @returns {{ids: Set<string>|null, at: number}}
 */
function getLiveSnapshot(bucket = ENV_BUCKET) {
  return { ids: liveIdsByBucket.get(bucket) || null, at: liveAtByBucket.get(bucket) || 0 };
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function first(...vals) {
  return vals.find((v) => v !== undefined && v !== null) ?? null;
}

/** Normalise un lead brut SNAPSS → colonnes de la table `prospects` ImmOS. */
function mapLead(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const snapssId = String(first(raw.id, raw._id, raw.uuid, raw.leadId, raw.lead_id) ?? '');
  if (!snapssId) return null;

  const prenom = first(raw.prenom, raw.firstName, raw.first_name, '') || '';
  const nom = first(raw.nom, raw.lastName, raw.last_name, raw.name, raw.fullName, '') || '';
  const nomContact = [prenom, nom].filter(Boolean).join(' ').trim() || null;

  // rdvAt : date+heure de RDV structurée, exposée par l'API partenaire v1 (champ vérifié
  // présent le 2026-07-12, ISO datetime unique, aligné sur createdAt/convertedAt). Devient
  // source de vérité du tri des RDV EN COMPLÉMENT de l'extraction vocale.
  const rdvAt = first(raw.rdvAt, raw.rdv_at, raw.rdvDatetime, raw.rdv_datetime);

  return {
    snapss_id: snapssId,
    nom_entreprise: first(raw.entreprise, raw.company, raw.companyName, raw.business, raw.nom_entreprise) || null,
    nom_contact: nomContact,
    // Normalisé E.164 (+33…) au stockage : tout affichage en aval (tunnel, fiche assistant,
    // brief) sort cliquable dans WhatsApp. Non normalisable → brut conservé (jamais de perte).
    telephone: (() => {
      const brut = first(raw.telephone, raw.phone, raw.tel, raw.phoneNumber, raw.mobile) || null;
      return brut ? (toE164(brut) || brut) : null;
    })(),
    email: first(raw.email, raw.mail) || null,
    statut: first(raw.statut, raw.status, raw.state) || 'NOUVEAU',
    metier: first(raw.metier, raw.job, raw.poste) || null,
    secteur: first(raw.secteur, raw.sector, raw.industry, raw.category) || null,
    segment: first(raw.segment, raw.plan, raw.offre, raw.tier) || null,
    // frustrations : ARRAY de codes (0-2), fourni UNIQUEMENT par GET /leads/:id — ABSENT de GET /leads.
    // La sync en masse (GET /leads) ne le voit donc JAMAIS ; la colonne est peuplée à la demande par le
    // tunnel. On n'écrit QUE si l'API renvoie un array exploitable, normalisé en VRAIE liste de chaînes
    // (colonne jsonb) — jamais une chaîne brute. Clé omise si absent → l'upsert n'écrase pas la valeur.
    ...(Array.isArray(raw.frustrations) && raw.frustrations.some((c) => typeof c === 'string' && c.trim())
      ? { frustrations: raw.frustrations.filter((c) => typeof c === 'string' && c.trim()) }
      : {}),
    // rdv_datetime : écrit UNIQUEMENT si l'API renvoie une valeur. Un rdvAt null (cas
    // actuel : Snapss expose le champ mais ne le peuple pas encore) ne doit jamais
    // écraser un rdv_datetime dicté par Arthur. "Local récent gagne" est en plus garanti
    // en amont (exclusion des leads dont dernier_appel_at < PROTECT_RECENT_MIN de l'upsert).
    ...(rdvAt ? { rdv_datetime: rdvAt } : {}),
  };
}

function unwrap(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    for (const k of ['data', 'leads', 'items', 'results', 'rows']) {
      if (Array.isArray(payload[k])) return payload[k];
    }
  }
  return [];
}

async function fetchLeads(apiKey) {
  const token = apiKey || process.env.SNAPSS_CRM_API_KEY || process.env.SNAPSS_TOKEN;
  if (!token) throw new SnapssAuthError('Clé API Snapss manquante (closer sans clé et pas de repli env).');
  if (!BASE_URL) throw new Error('SNAPSS_CRM_BASE_URL manquant dans .env.');

  const url = BASE_URL + LEADS_PATH;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(`Réseau SNAPSS : ${e.message}`);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401 || res.status === 403) {
    throw new SnapssAuthError(
      `SNAPSS a refusé le token (HTTP ${res.status}). Rafraîchis SNAPSS_TOKEN sur le portail affilié.`,
    );
  }
  if (!res.ok) throw new Error(`SNAPSS HTTP ${res.status} sur ${url}`);

  const json = await res.json().catch(() => { throw new Error('Réponse SNAPSS non-JSON.'); });
  return unwrap(json);
}

/**
 * Synchronise les leads SNAPSS d'UN closer → table `prospects` (Supabase).
 * Utilise la clé API du closer (repli env si absente) et range le snapshot dans SON bucket.
 * @param {{numero?:string, apiKey?:string}} [closer] - closer courant (défaut : clé env, bucket '__env__').
 * @returns {Promise<{ok, total, nouveaux, mis_a_jour, duree_ms}>}
 */
async function syncLeads(closer) {
  if (!supabase) throw new Error('Supabase non configuré.');
  const t0 = Date.now();
  const apiKey = closer && closer.apiKey;
  const bucket = bucketOf(closer);

  const raws = await fetchLeads(apiKey);
  if (!raws.length) {
    // API vide : on ne blanchit PAS le snapshot (une réponse [] fugace ≠ CRM vidé)
    console.warn('[SNAPSS-SYNC] API a renvoyé 0 lead — snapshot conservé');
    return { ok: true, total: 0, nouveaux: 0, mis_a_jour: 0, duree_ms: Date.now() - t0 };
  }

  const mapped = raws.map(mapLead).filter(Boolean);

  // IDs déjà en base → calculer nouveaux vs mis à jour. COMPTAGE UNIQUEMENT (l'upsert dédoublonne
  // par snapss_id quoi qu'il arrive). L'ancien .in() unique sur ~1000 UUID dépassait la limite de
  // requête PostgREST et échouait EN SILENCE (error jamais lu) → existingSet vide → "670 nouveaux"
  // à tort dans le log. Chunks de 200 + erreurs vérifiées ; un chunk KO → comptage inconnu (null),
  // jamais un faux chiffre.
  // statut + dernier_appel_at lus dans la même passe : servent aussi à détecter les
  // changements de statut EXTERNES (appels faits hors ImmOS — voir plus bas).
  const snapssIds = mapped.map((r) => r.snapss_id);
  const existingRows = new Map(); // snapss_id → { statut, dernier_appel_at } AVANT upsert
  let comptageOk = true;
  for (const ids of chunk(snapssIds, 200)) {
    const { data: existing, error } = await supabase
      .from('prospects').select('snapss_id, statut, dernier_appel_at').in('snapss_id', ids);
    if (error) {
      console.warn(`[SNAPSS-SYNC] comptage nouveaux KO (chunk de ${ids.length}): ${error.message}`);
      comptageOk = false;
      break;
    }
    for (const r of existing || []) existingRows.set(r.snapss_id, r);
  }
  const nouveaux = comptageOk ? mapped.filter((r) => !existingRows.has(r.snapss_id)).length : null;

  // GARDE "local récent gagne" : un lead dont l'action locale (dernier_appel_at) date de moins de
  // PROTECT_RECENT_MIN vient d'être écrit par le tunnel (statut + dernier_appel_at) → le local fait
  // foi. On l'EXCLUT de l'upsert (sinon la valeur CRM, potentiellement pas encore propagée, écraserait
  // le statut fraîchement posé). Il reste dans le snapshot live et sera re-synchronisé au cycle suivant.
  // (dernier_appel_at n'est de toute façon jamais dans l'upsert — mapLead ne le mappe pas.)
  const cutoff = new Date(Date.now() - PROTECT_RECENT_MS).toISOString();
  const { data: recents } = await supabase
    .from('prospects').select('snapss_id').not('snapss_id', 'is', null).gte('dernier_appel_at', cutoff);
  const proteges = new Set((recents || []).map((r) => r.snapss_id));
  const aUpserter = mapped.filter((r) => !proteges.has(r.snapss_id));
  if (proteges.size) console.log(`[SNAPSS-SYNC] ${proteges.size} lead(s) protégé(s) (action locale < ${PROTECT_RECENT_MIN}min) — statut non écrasé`);

  // UPSERT par chunks (evite le dépassement de requête Supabase)
  for (const ch of chunk(aUpserter, UPSERT_CHUNK)) {
    const { error } = await supabase
      .from('prospects')
      .upsert(ch, { onConflict: 'snapss_id' });
    if (error) throw new Error(`Supabase upsert prospects : ${error.message}`);
  }

  // APPELS HORS IMMOS (Arthur 2026-07-27) : un statut qui a CHANGÉ côté Snapss sans écriture
  // ImmOS récente = Arthur a traité le lead à la main (appel direct + MAJ dans le CRM). On
  // horodate dernier_appel_at à l'heure de la sync → le trieur (appeleAujourdhui) ne le
  // re-propose plus aujourd'hui. PAS de double écriture avec les chemins ImmOS (Répondu/NRP/
  // Perdu/CR vocal) : eux posent statut + dernier_appel_at en local ET patchent le CRM
  // immédiatement → au cycle suivant local == CRM, aucun diff détecté ; leur fenêtre de
  // propagation est couverte par la garde "local récent gagne" (protégés déjà hors de
  // aUpserter). Anti-course : n'écrit que si dernier_appel_at est encore null/plus vieux que
  // le cutoff (une écriture ImmOS qui arrive PENDANT la sync gagne toujours).
  let horsImmos = 0;
  if (comptageOk) {
    const externes = aUpserter
      .filter((r) => {
        const avant = existingRows.get(r.snapss_id);
        return avant && avant.statut && r.statut !== avant.statut;
      })
      .map((r) => r.snapss_id);
    const syncIso = new Date().toISOString();
    for (const ids of chunk(externes, 200)) {
      const { error } = await supabase
        .from('prospects')
        .update({ dernier_appel_at: syncIso })
        .in('snapss_id', ids)
        .or(`dernier_appel_at.is.null,dernier_appel_at.lt.${cutoff}`);
      if (error) { console.warn(`[SNAPSS-SYNC] horodatage hors-ImmOS KO : ${error.message}`); break; }
      horsImmos += ids.length;
    }
    if (horsImmos) console.log(`[SNAPSS-SYNC] ${horsImmos} changement(s) de statut hors ImmOS → dernier_appel_at = heure de sync`);
  }

  liveIdsByBucket.set(bucket, new Set(mapped.map((r) => r.snapss_id)));
  liveAtByBucket.set(bucket, Date.now());

  const result = {
    ok: true,
    total: mapped.length,
    nouveaux, // null = comptage indisponible (jamais un faux chiffre)
    mis_a_jour: nouveaux === null ? null : mapped.length - nouveaux,
    hors_immos: horsImmos, // leads horodatés (statut changé côté Snapss sans passer par ImmOS)
    duree_ms: Date.now() - t0,
  };
  console.log(`[SNAPSS-SYNC] ✓ ${result.total} leads · ${nouveaux === null ? '?' : nouveaux} nouveaux · ${result.duree_ms}ms`);
  return result;
}

module.exports = { syncLeads, getLiveSnapshot, mapLead };
