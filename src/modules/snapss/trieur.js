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
const { creneauxPourLead } = require('../../data/snapss-catalog');
const { runExtractionPass } = require('./echeance-notes');
const { rdvEpoch, parisMinutesOfDay, parisDayStr } = require('./rdv-time');

// Colonnes lues : planning du bloc 1 (rdv_datetime, date_relance, dernier_appel_at) + suivi GAGNE (F2a).
const SELECT_COLS = 'id, snapss_id, nom_entreprise, nom_contact, telephone, statut, metier, segment, rdv_datetime, date_relance, dernier_appel_at, date_dernier_suivi_gagne, created_at';

// File de base — ORDRE FINAL (Arthur 2026-07-21, re-séparé le soir même) :
//   A_CLOSER 0 (bypass fenêtre) · RAPPEL EXPLICITEMENT DEMANDÉ 0.5 (quasi-RDV, DEVANT les
//   NOUVEAU) · NOUVEAU 1 · NO_SHOW 2 · MÛR PAR ANCIENNETÉ 3 (déduit) · NRP_1 4 ·
//   NRP_2 ET APPELER ordinaires 5 · NRP_3 6. RDV_PRIS gérés à part par leur heure.
// Tout reste soumis à la fenêtre horaire métier (sauf A_CLOSER et métiers "journée").
const STATUT_RANK = { A_CLOSER: 0, NOUVEAU: 1, NO_SHOW: 2, NRP_1: 4, NRP_2: 5, APPELER: 5, NRP_3: 6 };
// DEUX VOIES "MÛR", à des rangs DIFFÉRENTS (re-séparation demandée par Arthur) :
//  - RAPPEL EXPLICITE (0.5) : le prospect a FIXÉ une échéance précise ("rappelez-moi le 10/07",
//    "jeudi") — date_relance dictée ou extraite — et elle est échue/aujourd'hui. Quasi-RDV :
//    il attend l'appel, il passe DEVANT les NOUVEAU.
//  - MÛR PAR ANCIENNETÉ (3) : DÉDUIT d'une attente active ancienne ("attend son logo" depuis
//    ≥ 14 j, cf. 0b) — signal plus mou, sous NO_SHOW, devant NRP_1.
// Un APPELER sans rien garde le rang ordinaire (5).
const APPELER_MUR_RANK = 0.5;
// RDV RATÉ (validé Arthur 2026-08-06) : un RDV_PRIS horodaté dont l'heure est PASSÉE n'est plus
// épinglé en tête à vie. Il ne ressort qu'à sa fenêtre horaire (l'heure du RDV original, où le
// prospect est généralement dispo), à partir du LENDEMAIN (le jour même est trop frais : Arthur a
// déjà reprogrammé), en base au rang RDV_RATE_RANK (juste après A_CLOSER, AVANT NOUVEAU) — jamais
// en interruption absolue.
const RDV_RATE_RANK = 0.8;
const RDV_RATE_FENETRE_MIN = 30; // +/- 30 min autour de l'heure du RDV original (strict)
const ANCIENNETE_RANK = 3;
const ANCIENNETE_SEUIL_JOURS = 14;
const ANCIENNETE_LISSAGE_MAX = 10; // au plus 10 boostés à la fois (plus vieilles notes d'abord)
const BASE_STATUTS = Object.keys(STATUT_RANK);
// Exclus de la file : PERDU, DEMO_FAITE. RDV_PRIS + A_CLOSER-avec-rdv → interruption.
// GAGNE (F2a) : ré-injecté par rotation de suivi tous les GAGNE_ROTATION_JOURS jours, tout en bas de la file.
const GAGNE_RANK = 100;
const GAGNE_ROTATION_JOURS = 3;
function rankOf(statut) { return statut === 'GAGNE' ? GAGNE_RANK : STATUT_RANK[statut]; }

// Fenêtres d'appel : lues depuis la SOURCE UNIQUE (snapss-catalog → creneauxPourLead),
// en minutes depuis minuit (heure de Paris). Renvoie les fenêtres strictes du metier,
// sinon le créneau garage 18h-20h (détection par nom sur les leads autre/null), sinon
// JOURNEE (null → tatoueur, coach, autre non-garage, null → jamais descendu).
// Aucune définition locale ici : trieur et assistant lisent la même table.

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
// ⚠️ `date_relance` est PARTAGÉE entre deux usages (décision Arthur 2026-07-21, pas de colonne
// dédiée pour l'instant) : échéance de rappel d'un APPELER, ET jour d'un RDV_PRIS "jour seul"
// (règle 0a : jour convenu sans heure — rdv_datetime reste null). Le statut du lead départage.
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;          // date_relance
const ISO_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/; // rdv_datetime (heure requise)

/** rdv_datetime exploitable : datetime ISO valide (heure comprise), UTC-ISO OU naïf Paris. */
function rdvValide(v) {
  return typeof v === 'string' && ISO_DT_RE.test(v) && !isNaN(rdvEpoch(v));
}
/** date_relance exploitable : "YYYY-MM-DD" valide. */
function dateRelanceValide(v) {
  const s = typeof v === 'string' ? v.slice(0, 10) : '';
  return ISO_DATE_RE.test(s) && !isNaN(new Date(s + 'T00:00:00Z').getTime());
}

/** Le lead est-il dans sa bonne fenêtre à nowMin ? Pas de fenêtre stricte → true (jamais descendu). */
function dansFenetre(lead, nowMin) {
  if (lead.statut === 'A_CLOSER') return true; // prêt à signer → appelable tout de suite, jamais descendu
  const f = creneauxPourLead(lead); // metier strict, sinon détection garage par nom (18h-20h), sinon JOURNEE
  if (!f) return true; // JOURNEE (tatoueur, coach, autre non-garage, null) → appelable en journée
  return f.some(([s, e]) => nowMin >= s && nowMin < e);
}

/**
 * rdv_datetime "dû" : format valide ET timestamp COMPLET (jour + heure) atteint/dépassé.
 * Comparaison en epoch absolu via rdv-time (la colonne mélange UTC-ISO venu de `rdvAt` et naïf
 * Paris dicté au vocal — un slice de chaîne lisait l'heure UTC comme de l'heure de Paris : RDV
 * dû 2 h trop tôt, voire la veille pour un RDV de 0h-2h). Un RDV demain, même si son heure du
 * jour "matche" l'heure courante, n'est JAMAIS dû ; un RDV d'hier jamais traité reste dû (épinglé).
 */
function rdvDu(lead, now) {
  if (!rdvValide(lead.rdv_datetime)) return false;
  return rdvEpoch(lead.rdv_datetime) <= now.getTime();
}

/**
 * Classe un RDV_PRIS pour la file (règle RDV raté validée Arthur 2026-08-06). @returns une de :
 *  - 'interruption' : RDV horodaté DÛ le jour même et dans sa fenêtre +/-30 min → tête absolue "pile à
 *                     l'heure" (comportement RDV du jour inchangé) ;
 *  - 'rappelRate'   : RDV horodaté raté un jour ANTÉRIEUR, ressorti UNIQUEMENT dans la fenêtre horaire
 *                     du RDV original (+/-30 min), à partir du lendemain, s'il n'a pas déjà été traité
 *                     aujourd'hui → base au rang RDV_RATE_RANK ;
 *  - 'jourSeul'     : RDV "jour seul" (règle 0a, sans heure : jour dans date_relance) dont le jour est
 *                     arrivé → interruption (inchangé) ;
 *  - 'absent'       : RDV futur ; RDV du jour même dépassé de plus de 30 min (trop frais, Arthur
 *                     reprogramme lui-même) ; hors fenêtre horaire ; ou déjà appelé aujourd'hui.
 * @param {number} nowMin - minutes depuis minuit (Paris) de `now` (parisMinutes).
 */
function classerRdvPris(lead, now, nowMin) {
  if (rdvValide(lead.rdv_datetime)) {
    const e = rdvEpoch(lead.rdv_datetime);
    if (e > now.getTime()) return 'absent'; // RDV futur → il ressortira à son heure (inchangé)
    const dansFenetreHoraire = Math.abs(nowMin - parisMinutesOfDay(new Date(e))) < RDV_RATE_FENETRE_MIN;
    if (parisDayStr(e) === parisDay(now)) {
      // Dû le jour même : dans les +/-30 min → interruption ; au-delà → trop frais (Arthur gère).
      return dansFenetreHoraire ? 'interruption' : 'absent';
    }
    // RDV raté un jour antérieur : rappel dès le lendemain, seulement à l'heure du RDV (+/-30 min).
    if (!dansFenetreHoraire) return 'absent';
    if (appeleAujourdhui(lead, now)) return 'absent'; // garde "déjà appelé aujourd'hui"
    return 'rappelRate';
  }
  // RDV "jour seul" (règle 0a) : jour convenu sans heure (date_relance), dû dès le jour venu (inchangé).
  if (dateRelanceValide(lead.date_relance) && String(lead.date_relance).slice(0, 10) <= parisDay(now)) {
    return 'jourSeul';
  }
  return 'absent';
}

/** Nombre de jours entiers écoulés entre deux "YYYY-MM-DD" (UTC). Dates pourries → Infinity (traité comme dû). */
function joursEcoules(fromIso, toIso) {
  const a = new Date(fromIso + 'T00:00:00Z').getTime();
  const b = new Date(toIso + 'T00:00:00Z').getTime();
  if (isNaN(a) || isNaN(b)) return Infinity;
  return Math.floor((b - a) / 86400000);
}

/**
 * F2a — un client GAGNE est-il DÛ pour son suivi ? Rotation fixe : jamais suivi (date nulle), ou dernier
 * suivi il y a >= GAGNE_ROTATION_JOURS jours. Indépendant de l'activité carte (rotation systématique).
 */
function gagneRotationDue(lead, now) {
  const last = lead.date_dernier_suivi_gagne;
  if (!last) return true;                       // jamais suivi → dû tout de suite
  const lastDay = parisDay(last);
  const today = parisDay(now);
  if (!lastDay || !today) return true;          // date illisible → dû (jamais bloqué à vie)
  return joursEcoules(lastDay, today) >= GAGNE_ROTATION_JOURS;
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
 * @param {{ignorerFenetre?:boolean}} [opts] - ignorerFenetre : ne pas exclure les leads hors de
 *   leur créneau métier (sprint filtré FORCÉ par le closer — option B validée, jamais silencieux).
 */
function trierFile(leads, now = new Date(), opts = {}) {
  const sansFenetre = !!opts.ignorerFenetre;
  const nowMin = parisMinutes(now);
  const interruptions = [];
  const base = [];
  const rappelsRates = new Set(); // ids des RDV_PRIS ratés ressortis → rang RDV_RATE_RANK dans la base

  for (const lead of leads || []) {
    try {
      // A_CLOSER portant un rdv_datetime VALIDE : comportement inchangé — interruption dès que dû,
      // absent si futur. A_CLOSER à rdv invalide → PAS ici → retombe en base (jamais perdu).
      if (lead.statut === 'A_CLOSER' && rdvValide(lead.rdv_datetime)) {
        if (rdvDu(lead, now)) interruptions.push(lead);
        continue;
      }
      // RDV_PRIS : cf. classerRdvPris (règle RDV raté 2026-08-06). Un RDV raté (jour antérieur) n'est
      // plus épinglé en tête à vie : il ne ressort qu'à sa fenêtre horaire, dès le lendemain, en base
      // au rang RDV_RATE_RANK (après A_CLOSER, avant NOUVEAU) — jamais en interruption absolue.
      if (lead.statut === 'RDV_PRIS') {
        const classe = classerRdvPris(lead, now, nowMin);
        if (classe === 'interruption' || classe === 'jourSeul') interruptions.push(lead);
        else if (classe === 'rappelRate') { base.push(lead); rappelsRates.add(lead.id); }
        continue; // 'absent' : futur, même-jour trop frais, hors fenêtre horaire, ou déjà appelé aujourd'hui
      }
      // F2a — client GAGNE : rotation de suivi (dû + fenêtre métier + pas déjà traité aujourd'hui).
      if (lead.statut === 'GAGNE') {
        if (!gagneRotationDue(lead, now)) continue;      // pas encore l'heure de la rotation 3 jours
        if (appeleAujourdhui(lead, now)) continue;       // déjà suivi aujourd'hui → pas re-proposé
        if (!sansFenetre && !dansFenetre(lead, nowMin)) continue; // respecte la fenêtre métier du client
        base.push(lead);
        continue;
      }
      if (!BASE_STATUTS.includes(lead.statut)) continue; // PERDU / DEMO_FAITE exclus
      // TEMPORAIRE : APPELER exclus du sprint — à réactiver après fix date_relance
      if (lead.statut === 'APPELER') continue;
      if (appeleAujourdhui(lead, now)) continue;         // déjà appelé aujourd'hui → pas re-proposé aujourd'hui
      // A_CLOSER sans rdv (ou rdv invalide) : priorité haute, jamais exclu par une relance.
      if (lead.statut !== 'A_CLOSER' && relanceFuture(lead, now)) continue;
      // Hors de sa fenêtre d'appel → EXCLU de la file (on ne rétrograde plus, on retire). dansFenetre
      // renvoie true pour A_CLOSER et les métiers "journée" → eux restent. NO_SHOW suit sa fenêtre.
      // sansFenetre (sprint filtré FORCÉ) → la fenêtre saute, sur décision explicite du closer.
      if (!sansFenetre && !dansFenetre(lead, nowMin)) continue;
      base.push(lead);
    } catch (e) {
      // Backstop ultime : une ligne malformée ne doit JAMAIS faire tomber toute la file.
      console.warn('[trieur] lead ignoré (données invalides):', e && e.message);
    }
  }

  // Interruptions RDV en TÊTE ABSOLUE, le plus tôt/en retard d'abord (epoch absolu : les deux
  // formats de rdv_datetime se comparent — un localeCompare de chaînes mélangées se trompait).
  // RDV "jour seul" (pas d'heure) : clé de tri = minuit UTC de son jour — POUR LE TRI SEULEMENT
  // (aucun T00:00 stocké ni affiché) → il passe avant les RDV horodatés du même jour.
  const cleInterruption = (l) => {
    const e = rdvEpoch(l.rdv_datetime);
    if (!isNaN(e)) return e;
    return new Date(String(l.date_relance).slice(0, 10) + 'T00:00:00Z').getTime() || 0;
  };
  interruptions.sort((a, b) => cleInterruption(a) - cleInterruption(b));

  // Base : uniquement les leads DANS leur fenêtre (les hors-fenêtre ont été exclus au-dessus).
  // Tri par priorité statut (APPELER mûr boosté), puis métier-en-fenêtre (à rang égal), puis
  // ancienneté (created_at asc, rotation équitable).
  const today = parisDay(now);

  // MÛRS PAR ANCIENNETÉ (validé Arthur 2026-07-16) : APPELER famille "attente" (note_attente_le,
  // posé en mémoire par echeance-notes) sans échéance explicite, dont la note a ≥ 14 j → rang 1.5
  // (sous les mûrs explicites 0.5 et les NOUVEAU 1, devant NO_SHOW/NRP). LISSAGE : au plus
  // ANCIENNETE_LISSAGE_MAX boostés à la fois, les notes les plus VIEILLES d'abord — le stock
  // initial (~33) s'écoule sur plusieurs jours au lieu de saturer les sprints.
  const anciensCandidats = base.filter((l) =>
    l.statut === 'APPELER' && !dateRelanceValide(l.date_relance)
    && typeof l.note_attente_le === 'string'
    && joursEcoules(l.note_attente_le, today) >= ANCIENNETE_SEUIL_JOURS);
  anciensCandidats.sort((a, b) => String(a.note_attente_le).localeCompare(String(b.note_attente_le)));
  const boostesAnciennete = new Set(anciensCandidats.slice(0, ANCIENNETE_LISSAGE_MAX).map((l) => l.id));

  const estMurExplicite = (lead) => lead.statut === 'APPELER' && dateRelanceValide(lead.date_relance)
    && String(lead.date_relance).slice(0, 10) <= today;
  const rankOfLead = (lead) => {
    if (rappelsRates.has(lead.id)) return RDV_RATE_RANK; // RDV raté ressorti : après A_CLOSER, avant NOUVEAU
    if (estMurExplicite(lead)) return APPELER_MUR_RANK;
    if (boostesAnciennete.has(lead.id)) return ANCIENNETE_RANK;
    return rankOf(lead.statut);
  };
  // PRIORITÉ MÉTIER EN FENÊTRE (Arthur 2026-07-21) : à RANG STATUT ÉGAL, un lead dont le métier a
  // une fenêtre stricte OUVERTE à cet instant (resto, coiffeur, institut, retail — et garage détecté
  // par nom) passe DEVANT les leads "journée" (tatoueur/coach/autre/null) : sa fenêtre est courte,
  // le "journée" reste appelable après. Ne change JAMAIS l'ordre entre rangs différents (un NRP_1
  // "autre" bat toujours un NRP_2 resto). Hors de toute fenêtre active — ou en sprint FORCÉ pour un
  // lead hors de SA fenêtre — boost neutre : comportement historique (rang puis ancienneté).
  const enFenetreActive = (lead) => {
    const f = creneauxPourLead(lead);
    return Array.isArray(f) && f.some(([s, e]) => nowMin >= s && nowMin < e) ? 0 : 1;
  };
  const fenetreBoost = new Map(base.map((l) => [l, enFenetreActive(l)]));
  base.sort((a, b) => {
    const ra = rankOfLead(a);
    const rb = rankOfLead(b);
    if (ra !== rb) return ra - rb;
    const fa = fenetreBoost.get(a);
    const fb = fenetreBoost.get(b);
    if (fa !== fb) return fa - fb;
    // Rappels explicites (0.5) : l'échéance la plus en retard d'abord.
    if (ra === APPELER_MUR_RANK) return String(a.date_relance).localeCompare(String(b.date_relance));
    // Ancienneté (3) : la note la plus vieille d'abord.
    if (ra === ANCIENNETE_RANK) return String(a.note_attente_le || '').localeCompare(String(b.note_attente_le || ''));
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });

  return [...interruptions, ...base];
}

// -------------------------------------------------- cache + SYNC (rythme 20 min)

// MULTI-CLOSER : un cache + un rythme de sync PAR CLOSER (bucket = numéro WhatsApp,
// '__env__' pour le repli mono-closer/urgence). getFileAppels lit le cache DU closer
// qui a lancé « go », jamais un cache global partagé → chacun sa file.
const ENV_BUCKET = '__env__';
function bucketOf(closer) { return (closer && closer.numero) || ENV_BUCKET; }

const _cacheByCloser = new Map(); // bucket → { leads, at, scoped, count }
const EMPTY_CACHE = { leads: [], at: 0, scoped: false, count: 0 };
function cacheFor(bucket) { return _cacheByCloser.get(bucket) || EMPTY_CACHE; }

const SYNC_INTERVAL_MS = 20 * 60 * 1000;
const _timers = new Map(); // bucket → interval handle

/**
 * SYNC (20 min) d'UN closer : rafraîchit le CRM avec SA clé (syncLeads(closer)) puis recharge
 * SON cache scopé live (snapshot vide → [] via scopeToLive fail-closed). Ne lève jamais.
 * @param {{numero?:string, apiKey?:string}} [closer]
 * @returns {Promise<object>} état du cache du closer.
 */
async function refreshCache(closer) {
  const bucket = bucketOf(closer);
  try {
    try { await syncLeads(closer); } catch (e) { console.warn(`[trieur] syncLeads KO (${bucket}, cache conservé):`, e.message); }
    const snap = getLiveSnapshot(bucket);
    let rows;
    try { rows = await fetchProspectRows(SELECT_COLS); }
    catch (e) {
      if (/date_dernier_suivi_gagne/i.test(e.message || '')) {
        // Migration 025 pas encore appliquée → repli sans la colonne (rotation GAGNE inerte d'ici là ;
        // le reste de la file continue de tourner). S'auto-corrige dès que la migration passe.
        console.warn('[trieur] colonne date_dernier_suivi_gagne absente (migration 025 à appliquer) — rotation GAGNE inerte');
        rows = await fetchProspectRows(SELECT_COLS.replace(', date_dernier_suivi_gagne', ''));
      } else throw e;
    }
    const leads = scopeToLive(rows, snap); // fail-closed : snapshot vide → [] (jamais la table partagée)
    const scoped = !!(snap && snap.ids && snap.ids.size);
    const entry = { leads, at: Date.now(), scoped, count: leads.length };
    _cacheByCloser.set(bucket, entry);
    console.log(`[trieur] cache[${bucket}] — ${leads.length} leads live${scoped ? '' : ' (⚠️ snapshot vide → file vide, fail-closed)'}`);
    // Mesure du gating date_relance (tâche 3) : les APPELER SANS date_relance restent INCLUS au
    // rang ordinaire (jamais exclus faute de donnée) — ce warning compte combien il en manque.
    const appelerSansDate = leads.filter((l) => l && l.statut === 'APPELER' && !l.date_relance).length;
    if (appelerSansDate) console.warn(`[trieur] ${appelerSansDate} APPELER sans date_relance [${bucket}] — inclus au rang ordinaire (mesure, pas d'exclusion)`);
    // Échéances de rappel des APPELER (notes CRM) : passe async NON bloquante — le premier "go"
    // n'attend pas 40 GET /leads/:id. Les échéances extraites patchent le cache au fil de l'eau.
    runExtractionPass(closer, leads, (leadId, patch) => patchCacheLead(closer, leadId, patch))
      .catch((e) => console.warn('[trieur] passe échéances KO:', e.message));
    return entry;
  } catch (err) {
    console.error(`[trieur] refreshCache KO (${bucket}):`, err.message);
    return cacheFor(bucket);
  }
}

/** Démarre le timer de sync 20 min DU closer (idempotent) avec une sync immédiate. */
function startSync(closer) {
  const bucket = bucketOf(closer);
  if (_timers.has(bucket)) return;
  refreshCache(closer);
  const timer = setInterval(() => refreshCache(closer), SYNC_INTERVAL_MS);
  if (timer.unref) timer.unref(); // ne bloque pas la sortie du process
  _timers.set(bucket, timer);
}
/** Arrête le timer d'un closer, ou TOUS si appelé sans argument (tests / shutdown). */
function stopSync(closer) {
  if (arguments.length === 0) { for (const t of _timers.values()) clearInterval(t); _timers.clear(); return; }
  const bucket = bucketOf(closer);
  const t = _timers.get(bucket);
  if (t) { clearInterval(t); _timers.delete(bucket); }
}

// ---------------------------------------------------------------- API publique

/** TRI LOCAL (continu) : file ordonnée du closer à l'instant `now`, lue depuis SON cache. Aucun I/O.
 * @param {{ignorerFenetre?:boolean}} [opts] - relayé à trierFile (sprint filtré FORCÉ hors fenêtre). */
function getFileAppels(closer, now = new Date(), opts = {}) {
  return trierFile(cacheFor(bucketOf(closer)).leads, now, opts);
}

/** Métadonnées du cache DU closer (pour le tunnel / debug). */
function cacheInfo(closer) {
  const c = cacheFor(bucketOf(closer));
  return { at: c.at, scoped: c.scoped, count: c.count };
}

/**
 * Met à jour un lead DANS le cache DU closer après une écriture du tunnel (statut, dernier_appel_at…).
 * Sans ça, getFileAppels lirait l'ancien instantané jusqu'à la prochaine resync (20 min) et re-proposerait
 * un lead qu'on vient de traiter. Ne fait rien si le lead n'est pas dans le cache du closer.
 */
function patchCacheLead(closer, leadId, patch) {
  const c = _cacheByCloser.get(bucketOf(closer));
  if (!c || !Array.isArray(c.leads) || !leadId || !patch) return;
  const i = c.leads.findIndex((l) => l && l.id === leadId);
  if (i >= 0) c.leads[i] = { ...c.leads[i], ...patch };
}

/** Tests uniquement : injecte le cache d'un closer sans réseau (closer optionnel → bucket '__env__'). */
function _setCacheForTest(leads, scoped = true, closer) {
  _cacheByCloser.set(bucketOf(closer), { leads, at: Date.now(), scoped, count: leads.length });
}

module.exports = {
  // tri pur + API
  trierFile, getFileAppels, cacheInfo, patchCacheLead,
  // sync 20 min
  refreshCache, startSync, stopSync,
  // constantes + helpers (testables)
  creneauxPourLead, STATUT_RANK, APPELER_MUR_RANK, RDV_RATE_RANK, RDV_RATE_FENETRE_MIN, ANCIENNETE_RANK, ANCIENNETE_SEUIL_JOURS, ANCIENNETE_LISSAGE_MAX,
  BASE_STATUTS, DEFAUT_RELANCE_JOURS, GAGNE_ROTATION_JOURS,
  dansFenetre, rdvDu, classerRdvPris, relanceEffective, relanceFuture, gagneRotationDue, joursEcoules, addDaysIso, parisNaive, parisDay,
  _setCacheForTest,
};
