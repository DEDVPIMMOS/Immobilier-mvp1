/**
 * snapss/trieur.js — Trieur de priorité de leads pour le tunnel d'appels.
 *
 * PUR + ISOLÉ : n'envoie aucun message, ne touche aucun bouton. Retourne seulement
 * une file ordonnée de leads que le tunnel (bloc suivant) consommera.
 *
 * DEUX RYTHMES DISTINCTS (ne pas confondre) :
 *   1. SYNC (toutes les 20 min) : refreshCache() → syncLeads() (le SEUL appel réseau) +
 *      fetchProspectRows + scopeToLive → alimente un cache mémoire.
 *   2. TRI LOCAL (en continu, à chaque getFileAppels(now)) : 100 % local sur le cache,
 *      aucun I/O, instantané. Applique l'ordre ci-dessous selon l'heure courante.
 *
 * SCOPE (critique) : JAMAIS de SELECT * sur `prospects` (table partagée, 873 lignes dont
 * des leads d'autres affiliés). On passe TOUJOURS par scopeToLive()/getLiveSnapshot(),
 * exactement comme assistant.js de Joachim (fonctions réutilisées, pas réécrites).
 */

const { syncLeads, getLiveSnapshot } = require('./sync');
const { fetchProspectRows, scopeToLive, parisMinutes } = require('./briefing');

// Colonnes lues : inclut les 3 colonnes planning du bloc 1 (rdv_datetime, date_relance, dernier_appel_at).
const SELECT_COLS = 'id, snapss_id, nom_entreprise, nom_contact, telephone, statut, metier, rdv_datetime, date_relance, dernier_appel_at, created_at';

// File de base — ordre de priorité par statut (index = rang, 0 = plus haut).
// A_CLOSER = priorité la plus haute dans la file (prêt à signer) — SAUF s'il a un rdv_datetime,
// auquel cas il se comporte comme RDV_PRIS (interruption à l'heure, voir trierFile).
const STATUT_RANK = { A_CLOSER: 0, NOUVEAU: 1, NRP_1: 2, NRP_2: 3, NO_SHOW: 4, APPELER: 5, NRP_3: 6 };
const BASE_STATUTS = Object.keys(STATUT_RANK);
// Exclus de la file : PERDU, GAGNE (et DEMO_FAITE, non listé). RDV_PRIS + A_CLOSER-avec-rdv → interruption.

// Fenêtres d'appel par METIER (minutes depuis minuit, heure de Paris).
// Valeurs = spéc bloc 2, identiques aux `creneaux` de snapss-catalog.argumentsParSecteur
// (là keyés par secteur/strings) mais ici keyés par `metier` et numériques pour le calcul.
// metier absent de cette table (tatoueur, coach, autre, null) → pas de fenêtre stricte → jamais descendu.
const FENETRES = {
  coiffeur:   [[13 * 60, 15 * 60]],                                  // 13h-15h
  restaurant: [[9 * 60 + 30, 11 * 60 + 30], [15 * 60 + 30, 17 * 60 + 30]], // 9h30-11h30 · 15h30-17h30
  institut:   [[13 * 60, 15 * 60]],                                  // 13h-15h
  retail:     [[10 * 60, 12 * 60], [14 * 60, 17 * 60]],              // 10h-12h · 14h-17h
};

// ------------------------------------------------- helpers temps (heure de Paris)

/**
 * "YYYY-MM-DDTHH:MM" mur-Paris naïf. rdv_datetime est dicté en heure de Paris et stocké
 * sans fuseau ; le serveur Railway tourne en UTC → on compare des murs-Paris, pas des UTC.
 */
function parisNaive(date) {
  const s = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
  return s.replace(' ', 'T'); // "2026-07-10 09:30" → "2026-07-10T09:30"
}
/** "YYYY-MM-DD" mur-Paris. Renvoie null si la date est invalide (JAMAIS de throw — cf. Intl.format(Invalid Date)). */
function parisDay(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  return parisNaive(d).slice(0, 10);
}

// Formats attendus. analyze.js les valide déjà en amont ; on re-garde ici contre toute donnée
// tierce/legacy dans la table partagée (une ligne pourrie ne doit ni crasher, ni piéger un lead).
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;          // date_relance
const ISO_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/; // rdv_datetime (heure requise)

/** rdv_datetime exploitable : datetime ISO valide (heure comprise). */
function rdvValide(v) {
  return typeof v === 'string' && ISO_DT_RE.test(v) && !isNaN(new Date(v).getTime());
}
/** date_relance exploitable : "YYYY-MM-DD" valide. */
function dateRelanceValide(v) {
  const s = typeof v === 'string' ? v.slice(0, 10) : '';
  return ISO_DATE_RE.test(s) && !isNaN(new Date(s + 'T00:00:00Z').getTime());
}

/** Le lead est-il dans sa bonne fenêtre à nowMin ? Pas de fenêtre définie → true (jamais descendu). */
function dansFenetre(lead, nowMin) {
  if (lead.statut === 'A_CLOSER') return true; // prêt à signer → appelable tout de suite, jamais descendu
  const f = FENETRES[lead.metier];
  if (!f) return true; // tatoueur, coach, autre, null → appelable en journée
  return f.some(([s, e]) => nowMin >= s && nowMin < e);
}

/** rdv_datetime "dû" : format valide ET heure atteinte/dépassée (jamais avant l'heure). Invalide → false. */
function rdvDu(lead, now) {
  if (!rdvValide(lead.rdv_datetime)) return false;
  return lead.rdv_datetime.slice(0, 16) <= parisNaive(now).slice(0, 16);
}

/** "YYYY-MM-DD" + n jours → "YYYY-MM-DD" (arithmétique UTC, gère les bornes de mois). */
function addDaysIso(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Délai de relance par défaut quand un APPELER n'a aucune date dictée (le prospect "doit rappeler"
// mais ne le fait jamais → on le ressort après ce délai).
const DEFAUT_RELANCE_JOURS = 7;

/**
 * Date de relance EFFECTIVE d'un lead (cascade) :
 *  1. date_relance dictée (analyze.js) → prioritaire ;
 *  2. sinon, APPELER avec dernier_appel_at → dernier_appel_at + 7 j (défaut, ancré au jour de l'appel) ;
 *  3. sinon → null (pas d'exclusion).
 * @returns {?string} "YYYY-MM-DD" ou null
 */
function relanceEffective(lead) {
  // 1. date dictée VALIDE → prioritaire ; malformée → ignorée (jamais d'exclusion permanente)
  if (dateRelanceValide(lead.date_relance)) return String(lead.date_relance).slice(0, 10);
  // 2. APPELER + dernier_appel_at PARSABLE → défaut +7 j (ancré au jour de l'appel)
  if (lead.statut === 'APPELER' && lead.dernier_appel_at) {
    const jourAppel = parisDay(lead.dernier_appel_at); // null si invalide → pas de défaut
    if (jourAppel) return addDaysIso(jourAppel, DEFAUT_RELANCE_JOURS);
  }
  return null;
}

/** Relance (dictée OU défaut cascade) dans le futur → exclu aujourd'hui. Aujourd'hui/passé → reste. */
function relanceFuture(lead, now) {
  const d = relanceEffective(lead);
  return !!d && d > parisDay(now);
}

/**
 * Appelé aujourd'hui (jour de Paris de dernier_appel_at == aujourd'hui) → on ne le re-propose plus
 * dans la file aujourd'hui. Garde persistante (dernier_appel_at survit à la resync) : un lead traité
 * dans le tunnel — même NRP/NOUVEAU qui restent "appelables" par statut — ne ressort pas le jour même,
 * y compris après un "reset" ou une nouvelle session. Repart appelable le lendemain.
 */
function appeleAujourdhui(lead, now) {
  if (!lead.dernier_appel_at) return false;
  const jour = parisDay(lead.dernier_appel_at); // null si date invalide
  return jour !== null && jour === parisDay(now);
}

// ------------------------------------------------------------------- tri PUR

/**
 * Trie une liste de leads (déjà scopée live) selon les règles du tunnel à l'instant `now`.
 * PUR : aucune I/O, aucun état. @returns {Array} file ordonnée (interruptions RDV en tête).
 */
function trierFile(leads, now = new Date()) {
  const nowMin = parisMinutes(now);
  const interruptions = [];
  const base = [];

  for (const lead of leads || []) {
    try {
      // Interruption à l'heure : RDV_PRIS, ET A_CLOSER portant un rdv_datetime VALIDE (même comportement).
      // dû → tête absolue ; futur → absent. A_CLOSER à rdv invalide → PAS ici → retombe en base (jamais perdu).
      if (lead.statut === 'RDV_PRIS' || (lead.statut === 'A_CLOSER' && rdvValide(lead.rdv_datetime))) {
        if (rdvDu(lead, now)) interruptions.push(lead);
        continue;
      }
      if (!BASE_STATUTS.includes(lead.statut)) continue; // PERDU / GAGNE / DEMO_FAITE exclus
      if (appeleAujourdhui(lead, now)) continue;         // déjà appelé aujourd'hui → pas re-proposé aujourd'hui
      // A_CLOSER sans rdv (ou rdv invalide) : priorité haute, jamais exclu par une relance.
      if (lead.statut !== 'A_CLOSER' && relanceFuture(lead, now)) continue;
      base.push(lead);
    } catch (e) {
      // Backstop ultime : une ligne malformée ne doit JAMAIS faire tomber toute la file.
      console.warn('[trieur] lead ignoré (données invalides):', e && e.message);
    }
  }

  // Interruptions RDV en TÊTE ABSOLUE, le plus tôt/en retard d'abord.
  interruptions.sort((a, b) => String(a.rdv_datetime).localeCompare(String(b.rdv_datetime)));

  // Base : dans la fenêtre d'abord, puis priorité statut, puis ancienneté (created_at asc, rotation équitable).
  base.sort((a, b) => {
    const wa = dansFenetre(a, nowMin) ? 0 : 1;
    const wb = dansFenetre(b, nowMin) ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const ra = STATUT_RANK[a.statut];
    const rb = STATUT_RANK[b.statut];
    if (ra !== rb) return ra - rb;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });

  return [...interruptions, ...base];
}

// -------------------------------------------------- cache + SYNC (rythme 20 min)

let _cache = { leads: [], at: 0, scoped: false, count: 0 };
const SYNC_INTERVAL_MS = 20 * 60 * 1000;
let _timer = null;

/**
 * SYNC (20 min) : rafraîchit le CRM (syncLeads = SEUL appel réseau) puis recharge le cache
 * scopé live (jamais les 873). Ne lève jamais. @returns {object} état du cache.
 */
async function refreshCache() {
  try {
    try { await syncLeads(); } catch (e) { console.warn('[trieur] syncLeads KO (cache conservé):', e.message); }
    const snap = typeof getLiveSnapshot === 'function' ? getLiveSnapshot() : { ids: null };
    const rows = await fetchProspectRows(SELECT_COLS);
    const leads = scopeToLive(rows, snap); // filtré aux IDs de la dernière synchro OK — jamais les 873
    const scoped = !!(snap && snap.ids && snap.ids.size);
    _cache = { leads, at: Date.now(), scoped, count: leads.length };
    console.log(`[trieur] cache — ${leads.length} leads live${scoped ? '' : ' (⚠️ snapshot vide, non scopé)'}`);
  } catch (err) {
    console.error('[trieur] refreshCache KO:', err.message);
  }
  return _cache;
}

/** Démarre le timer de sync 20 min (idempotent) avec une sync immédiate. À appeler par le tunnel/serveur. */
function startSync() {
  if (_timer) return;
  refreshCache();
  _timer = setInterval(refreshCache, SYNC_INTERVAL_MS);
  if (_timer.unref) _timer.unref(); // ne bloque pas la sortie du process
}
function stopSync() { if (_timer) { clearInterval(_timer); _timer = null; } }

// ---------------------------------------------------------------- API publique

/** TRI LOCAL (continu) : file ordonnée à l'instant `now`, lue depuis le cache. Aucun I/O. */
function getFileAppels(now = new Date()) {
  return trierFile(_cache.leads, now);
}

/** Métadonnées du cache (pour le tunnel / debug). */
function cacheInfo() { return { at: _cache.at, scoped: _cache.scoped, count: _cache.count }; }

/**
 * Met à jour un lead DANS le cache en mémoire après une écriture du tunnel (statut, dernier_appel_at…).
 * Sans ça, getFileAppels lirait l'ancien instantané jusqu'à la prochaine resync (20 min) et re-proposerait
 * un lead qu'on vient de traiter. Ne fait rien si le lead n'est pas dans le cache.
 */
function patchCacheLead(leadId, patch) {
  if (!_cache || !Array.isArray(_cache.leads) || !leadId || !patch) return;
  const i = _cache.leads.findIndex((l) => l && l.id === leadId);
  if (i >= 0) _cache.leads[i] = { ..._cache.leads[i], ...patch };
}

/** Tests uniquement : injecte un cache sans réseau. */
function _setCacheForTest(leads, scoped = true) { _cache = { leads, at: Date.now(), scoped, count: leads.length }; }

module.exports = {
  // tri pur + API
  trierFile, getFileAppels, cacheInfo, patchCacheLead,
  // sync 20 min
  refreshCache, startSync, stopSync,
  // constantes + helpers (testables)
  FENETRES, STATUT_RANK, BASE_STATUTS, DEFAUT_RELANCE_JOURS,
  dansFenetre, rdvDu, relanceEffective, relanceFuture, addDaysIso, parisNaive, parisDay,
  _setCacheForTest,
};
