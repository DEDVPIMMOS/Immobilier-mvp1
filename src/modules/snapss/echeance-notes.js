/**
 * snapss/echeance-notes.js — Échéance de rappel des leads APPELER, extraite de leurs notes CRM.
 *
 * Problème produit : un APPELER dont la note dit "rappeler en septembre" ne doit PAS sortir
 * dans le sprint d'aujourd'hui — il doit remonter à sa date. L'échéance est extraite de la
 * DERNIÈRE vraie note du lead (GET /leads/:id), ancrée sur la DATE DE LA NOTE (champ createdAt,
 * vérifié peuplé le 2026-07-15) pour résoudre les dates relatives ("dans 15 jours" noté il y a
 * 3 semaines = déjà échu).
 *
 * RÈGLE D'OR : une date fausse est pire que pas de date. Extraction 100 % DÉTERMINISTE (regex,
 * pas de LLM) ; tout ce qui n'est pas clairement datable → null (le lead garde le comportement
 * historique du trieur). Le résultat va dans la colonne LOCALE prospects.date_relance
 * (déjà lue par trieur.relanceEffective) — JAMAIS d'écriture vers le CRM Snapss ici.
 *
 * Deux exports :
 *  - extraireEcheance(texte, noteAtIso, now) : PUR, testable → "YYYY-MM-DD" | null
 *  - runExtractionPass(closer, leads, onPatch) : passe async lancée par trieur.refreshCache
 *    (fire-and-forget) — GET /leads/:id des APPELER sans date_relance, extraction, persistance.
 */

'use strict';

const { supabase } = require('../../shared/supabase');
const { snapssGet } = require('./client');
const { parisDayStr } = require('./rdv-time');

// ------------------------------------------------------------------ helpers date

/** "YYYY-MM-DD" + n jours (arithmétique UTC, gère mois/années). */
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "YYYY-MM-DD" + n mois (jour plafonné par Date UTC — dérive de fin de mois acceptable ici). */
function addMonths(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
/** Jour de semaine ISO (1 = lundi … 7 = dimanche) d'un "YYYY-MM-DD". */
function isoDow(iso) {
  const d = new Date(iso + 'T00:00:00Z').getUTCDay(); // 0 = dimanche
  return d === 0 ? 7 : d;
}
/** Minuscules sans accents (les notes sont pleines de fautes : "aout", "Mecredi"…).
 * Apostrophes COURBES normalisées en ASCII : "d’ici 1 mois" (clavier iPhone) doit matcher
 * les patterns "d'ici" (faux négatif réel relevé le 2026-07-16, lead O' MY FOOD). */
function fold(s) {
  return String(s || '').toLowerCase().replace(/[’‘]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const MOIS_RE = MOIS.join('|');
// "mecredi" (faute réelle du corpus) toléré pour mercredi.
const JOURS = [['lundi'], ['mardi'], ['mercredi', 'mecredi'], ['jeudi'], ['vendredi'], ['samedi'], ['dimanche']];
const JOURS_RE = JOURS.flat().join('|');

// GARDE ANTI-FAUX-POSITIFS (revue adversariale 2026-07-15). Une date n'est une ÉCHÉANCE que si :
//  - la note contient un mot d'intention de rappel (TRIGGER_RE), OU la note est COURTE (elle EST
//    l'échéance : "septembre", "17H30", "Mecredi, vers 14h30"), OU le mois porte un préfixe
//    directionnel ("pour/d'ici/après/jusqu'à/début… septembre") ;
//  - ET la note ne contient AUCUN marqueur de PASSÉ/CONTEXTE (EXCLUS_RE) : "ne répond plus depuis
//    janvier", "RDV raté mercredi dernier", "a signé en 2025", "fermé le lundi", "boutique ouverte
//    en janvier" ne sont PAS des échéances. Doute → null (règle d'or).
// Ne s'applique PAS aux formes déjà directionnelles par construction ("dans X jours", "semaine
// prochaine", "mois prochain").
const TRIGGER_RE = /(rappel\w*|rappl|recontact\w*|relance\w*|revoir|reviens|revient|rdv|rendez[\s-]?vous|dispo\w*|redit|repasse|on se (cale|voit|fait|rapp))/;
// Texte déjà "fold" (accents retirés). \b partout : "l'ouverture" ≠ "ouvert", "enseigne" ≠ "signé".
const EXCLUS_RE = /\b(?:depuis|il y a|derniere?|passee?|ouverte?s?|signe\w*|etait|ferme\w*|rate\w*|manque\w*|vus?|rencontr\w*)\b|\bappele\s/;
// Préfixe directionnel de mois : "pour septembre", "pr septembre", "d'ici", "vers", "jusqu'à",
// "courant", "début/mi/fin", "après" — vaut intention même sans mot de rappel.
const MOIS_DIRECTIONNELS = '(?:pour|pr|d\\s?\'?\\s?ici|dici|vers|courant|jusqu\\s?\'?\\s?a|apres|debut|mi|fin)';

/** Prochain mois `m` (1-12) STRICTEMENT après `anchor` ("YYYY-MM-DD"), au jour `jour`. */
function prochainMois(anchor, m, jour) {
  const y = Number(anchor.slice(0, 4));
  const pad = (n) => String(n).padStart(2, '0');
  let cand = `${y}-${pad(m)}-${pad(jour)}`;
  if (cand <= anchor) cand = `${y + 1}-${pad(m)}-${pad(jour)}`;
  return cand;
}

// ------------------------------------------------------------------ extraction PURE

/**
 * Extrait l'échéance de rappel d'un texte de note, ancrée sur la date de la note.
 * @param {string} texte - contenu de la note (champ `action` de l'API)
 * @param {string} noteAtIso - `createdAt` de la note (ISO UTC)
 * @param {Date} [now] - uniquement pour le garde-fou "pas plus de 2 ans dans le futur"
 * @returns {?string} "YYYY-MM-DD" ou null si rien de clairement datable
 */
function extraireEcheance(texte, noteAtIso, now = new Date()) {
  if (!texte || !noteAtIso) return null;
  const anchor = parisDayStr(new Date(noteAtIso)); // jour Paris de la note
  if (!anchor) return null;
  const t = ' ' + fold(texte).replace(/[\n\r]+/g, ' ') + ' ';
  const tTrim = t.trim();
  const trigger = TRIGGER_RE.test(t);
  const exclu = EXCLUS_RE.test(t);
  // gate(n) : la note parle bien d'un RAPPEL (mot d'intention) ou EST l'échéance (note courte),
  // et ne contient aucun marqueur de passé/contexte. Sinon → on ne date pas (doute → null).
  const gate = (n) => !exclu && (trigger || tTrim.length <= n);
  let d = null;

  // 1. Date explicite "10/07" ou "10/07/2026" (jour/mois[/année]).
  //    Gate serré (12 car.) : "il gere 2/3 boutiques", "ouvert 7/7", "note du 12/06 : pas
  //    intéressé" ne sont PAS des échéances — seuls "10/07" seul ou "rappel le 10/07" passent.
  let m = gate(12) ? t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/) : null;
  if (m) {
    const jj = Number(m[1]); const mm = Number(m[2]);
    if (jj >= 1 && jj <= 31 && mm >= 1 && mm <= 12) {
      const pad = (n) => String(n).padStart(2, '0');
      if (m[3]) {
        const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        d = `${y}-${pad(mm)}-${pad(jj)}`;
      } else {
        const y = Number(anchor.slice(0, 4));
        d = `${y}-${pad(mm)}-${pad(jj)}`;
        if (d < anchor) d = `${y + 1}-${pad(mm)}-${pad(jj)}`;
      }
    }
  }

  // 2. "le 15 septembre" (jour + nom de mois).
  if (!d && gate(30)) {
    m = t.match(new RegExp('\\b(\\d{1,2})\\s+(' + MOIS_RE + ')\\b'));
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) {
      d = prochainMois(anchor, MOIS.indexOf(m[2]) + 1, Number(m[1]));
    }
  }

  // 3. "dans / d'ici / sous X jours|semaines|mois|ans" (+ "1 an et demi", "2-3 mois" → borne basse).
  if (!d) {
    m = t.match(/\b(?:dans|d'ici|d ici|sous|apres|dici)\s+(\d{1,2})(?:\s*(?:-|a|ou)\s*\d{1,2})?\s*(jours?|semaines?|mois|ans?)\b(\s*et\s*demie?)?/);
    if (m) {
      const n = Number(m[1]);
      const demi = !!m[3];
      if (/^jour/.test(m[2])) d = addDays(anchor, n);
      else if (/^semaine/.test(m[2])) d = addDays(anchor, n * 7);
      else if (m[2] === 'mois') d = addMonths(anchor, n);
      else d = addMonths(anchor, n * 12 + (demi ? 6 : 0));
    }
  }

  // 4. "mercredi [semaine prochaine]" — jour de semaine, prochaine occurrence après la note.
  //    Gate : "RDV raté mercredi dernier", "fermé le lundi", "appelé lundi" → exclus.
  if (!d && gate(30)) {
    m = t.match(new RegExp('\\b(' + JOURS_RE + ')\\b(.{0,20}?semaine\\s+(?:prochaine|pro)\\b)?'));
    if (m) {
      const target = JOURS.findIndex((alts) => alts.includes(m[1])) + 1; // 1-7
      const cur = isoDow(anchor);
      if (m[2]) {
        // "mercredi semaine prochaine" : le jour visé DANS la semaine suivante
        const nextMonday = addDays(anchor, 8 - cur);
        d = addDays(nextMonday, target - 1);
      } else {
        let delta = (target - cur + 7) % 7;
        if (delta === 0) delta = 7; // "mercredi" dit un mercredi = celui d'après
        d = addDays(anchor, delta);
      }
    }
  }

  // 5. "semaine prochaine / semaine pro / début de semaine pro" → lundi de la semaine suivante.
  if (!d && /\bsemaine\s+(prochaine|pro)\b/.test(t)) {
    d = addDays(anchor, 8 - isoDow(anchor));
  }
  // 5bis. "mois prochain" → 1er du mois suivant.
  if (!d && /\bmois\s+prochain\b/.test(t)) {
    d = addMonths(anchor.slice(0, 8) + '01', 1);
  }

  // 6. Nom de mois ("septembre", "début septembre", "fin novembre", "octobre/novembre" → le plus tôt,
  //    "après août" → mois suivant). début → 1, mi → 15, fin → 25, défaut → 1 (plus tôt = plus sûr).
  //    Autorisé si : intention de rappel (trigger) OU note courte OU préfixe directionnel sur CE mois
  //    ("pour/pr/d'ici/vers/jusqu'à/courant septembre") — et JAMAIS avec un marqueur de passé.
  if (!d && !exclu) {
    // "debut-mi aout" → borne basse (début) : le préfixe debut absorbe un "mi" accolé.
    const re = new RegExp('(' + MOIS_DIRECTIONNELS + '[\\s-]*(?:de\\s+|d\\s+)?(?:mi[\\s-]+)?)?\\b(' + MOIS_RE + ')\\b', 'g');
    let best = null;
    let mm2;
    while ((mm2 = re.exec(t)) !== null) {
      const mod = fold(mm2[1] || '');
      const directionnel = mod.length > 0;
      if (!trigger && tTrim.length > 30 && !directionnel) continue; // mois nu dans une note longue sans intention → contexte
      let moisIdx = MOIS.indexOf(mm2[2]) + 1; // 1-12
      let jour = 1;
      if (/^apres/.test(mod)) { moisIdx = moisIdx === 12 ? 1 : moisIdx + 1; }
      else if (/^mi/.test(mod)) jour = 15;
      else if (/^fin/.test(mod)) jour = 25;
      const cand = prochainMois(anchor, moisIdx, jour);
      if (!best || cand < best) best = cand; // plusieurs mois cités → le plus tôt
    }
    if (best) d = best;
  }

  // 7. "début 2027" (année explicite) · "fin d'année" → 1er décembre · "à la rentrée" → 1er septembre.
  //    Même gate ("a signé en 2025", "travaille avec eux depuis 2024" ne sont pas des échéances).
  if (!d && gate(30)) {
    m = t.match(/\b(?:debut|courant|en|pour|pr|d\s?'?\s?ici)\s+(20\d{2})\b/);
    if (m) d = `${m[1]}-01-01`;
  }
  if (!d && gate(30) && /\bfin\s+d\s?'?\s?annee\b/.test(t)) d = prochainMois(anchor, 12, 1);
  if (!d && gate(30) && /\bla\s+rentree\b/.test(t)) d = prochainMois(anchor, 9, 1);

  // 8. Rappel INTRA-JOUR ("dans 15 minutes", "dans 1h30", "tout à l'heure", "fin de journée",
  //    "17h30" seul, "demain") → le jour de la note (demain → +1). Si la note est vieille,
  //    l'échéance est passée → le lead est mûr, c'est le comportement voulu.
  //    Gate 15 car. pour l'heure nue : "ouvert de 9h30 à 19h00" (horaires) ne date rien.
  if (!d) {
    // "dans X minutes/heures" : directionnel par construction (comme la règle 3) — pas de gate,
    // sinon "n'était pas dispo, rappel dans 15 minutes" serait perdu à cause du "était" contextuel.
    if (/\bdans\s+(?:une?\s+)?(?:\d+\s*)?(?:min(?:ute)?s?|heures?|h(?:\d{2})?)\b/.test(t)) d = anchor;
    else if (!exclu && /\bdemain\b/.test(t)) d = addDays(anchor, 1);
    else if (
      !exclu && (trigger || tTrim.length <= 15) && (
        /\btout\s+a\s+l\s?'?\s?heure\b/.test(t)
        || /\bfin\s+de\s+journee\b/.test(t)
        || /(?:^|\s)\d{1,2}\s?h\s?\d{2}(?:\s|$)/.test(t) // "17h30" / "17H30" seul
      )
    ) d = anchor;
  }

  if (!d) return null;
  // Garde-fous : date valide, jamais plus de 2 ans dans le futur (probable erreur de parsing),
  // jamais plus de ~13 mois dans le passé (une "échéance" aussi vieille est du contexte mal lu).
  if (isNaN(new Date(d + 'T00:00:00Z').getTime())) return null;
  const today = parisDayStr(now) || anchor;
  if (d > addMonths(today, 24)) return null;
  if (d < addDays(today, -400)) return null;
  return d;
}

// ------------------------------------------------------------------ passe d'extraction

// Mémoire process : leads déjà examinés SANS échéance trouvée (évite de re-fetcher leur détail
// à chaque resync 20 min). Re-vérifiés toutes les CHECK_TTL_MS (une nouvelle note peut arriver).
const CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_PAR_PASSE = 40; // borne la durée d'une passe (~45 s à 1,1 s/appel) ; le reste au cycle suivant
const _checkedAt = new Map(); // snapss_id → timestamp du dernier examen
let _passRunning = false;     // une seule passe à la fois (tous closers confondus — même rate limit)

// FALLBACK PAR ANCIENNETÉ (validé Arthur 2026-07-16) — un APPELER sans échéance dans le TEXTE
// n'est pas sans information : la DATE de sa note l'est. Famille "ATTENTE en cours" (B) uniquement
// ("il attend que…", "doit réfléchir", "doit me rappeler", recap/mail à envoyer…) : la note date
// l'attente, et une attente de ≥ 14 j est mûre. La famille C ("pas chaud", "en vacances, marre
// d'être dérangé", "pas attribué"…) est EXCLUE : jamais remontée par ancienneté (gérée à la main).
// Regex validée sur le dump réel des 54 sans-échéance du 2026-07-16 (31 B / 23 C).
const ATTENTE_RE = /(attend|reflechi|refl|doit (me |nous )?rappeler|doit rappeler|rappl|doit en parler|associe|reviens vers|revient vers|recontact|devis|recap|occupe|budget|pas le (bon )?moment|plus tard|verra|envoyer|envoie|mail|se decider|hesit)/;
// snapss_id → createdAt ISO de la dernière vraie note (famille B, sans échéance explicite).
// EN MÉMOIRE uniquement (aucune écriture DB) : re-projeté sur le cache trieur à chaque passe
// via onPatch (champ synthétique note_attente_le, jour Paris).
const _attenteBySnapssId = new Map();

/** Dernière VRAIE note (exclut les lignes "Statut …"), la plus récente d'abord. */
function derniereNote(detail) {
  const notes = detail && Array.isArray(detail.notes) ? detail.notes : [];
  const real = notes
    .filter((n) => n && typeof n.action === 'string' && n.action.trim() && !n.action.trim().startsWith('Statut'))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return real[0] || null;
}

/**
 * Passe d'extraction pour UN closer : ses leads APPELER sans date_relance → GET /leads/:id,
 * extraction depuis la dernière note, persistance LOCALE (prospects.date_relance, seulement si
 * la colonne est encore vide — une date dictée par le closer entre-temps n'est jamais écrasée).
 * Ne lève jamais. @param {Function} [onPatch] - callback (leadId, patch) pour patcher le cache trieur.
 * @returns {Promise<{examined:number, extracted:number, skipped?:boolean}>}
 */
async function runExtractionPass(closer, leads, onPatch) {
  if (_passRunning) return { examined: 0, extracted: 0, skipped: true };
  _passRunning = true;
  try {
    const nowMs = Date.now();
    const todo = (leads || []).filter((l) =>
      l && l.statut === 'APPELER' && l.snapss_id && !l.date_relance
      && nowMs - (_checkedAt.get(l.snapss_id) || 0) > CHECK_TTL_MS,
    ).slice(0, MAX_PAR_PASSE);
    let examined = 0, extracted = 0;
    for (const l of todo) {
      let detail = null;
      try { detail = await snapssGet(`/leads/${encodeURIComponent(l.snapss_id)}`, { apiKey: closer && closer.apiKey }); }
      catch (e) {
        // Marqué "examiné" MÊME en erreur : un lead qui 404 en permanence ne doit pas être
        // re-fetché à chaque cycle de 20 min (retry naturel à l'expiration du TTL 6 h).
        _checkedAt.set(l.snapss_id, Date.now());
        console.warn(`[echeance] GET /leads/:id KO (${l.snapss_id}): ${e.message}`);
        continue;
      }
      _checkedAt.set(l.snapss_id, Date.now());
      examined++;
      const note = derniereNote(detail);
      if (!note) { _attenteBySnapssId.delete(l.snapss_id); continue; }
      // Une note ANTÉRIEURE au dernier appel est déjà traitée : son échéance a été consommée
      // par cet appel (applyLocalScheduling remet date_relance à null). Sans ce garde, la passe
      // ré-extrairait la même vieille date à chaque TTL et re-boosterait le lead à vie.
      // Même logique pour l'attente : "doit me rappeler" noté AVANT mon dernier appel est périmé.
      if (l.dernier_appel_at && String(note.createdAt || '') <= String(l.dernier_appel_at)) {
        _attenteBySnapssId.delete(l.snapss_id);
        continue;
      }
      const echeance = extraireEcheance(note.action, note.createdAt);
      if (!echeance) {
        // Pas d'échéance dans le texte → fallback ancienneté si la note est une ATTENTE (famille B).
        if (ATTENTE_RE.test(fold(note.action))) _attenteBySnapssId.set(l.snapss_id, String(note.createdAt || ''));
        else _attenteBySnapssId.delete(l.snapss_id); // famille C : jamais par ancienneté
        continue;
      }
      _attenteBySnapssId.delete(l.snapss_id); // échéance explicite → l'ancienneté ne s'applique plus
      if (supabase) {
        // .is('date_relance', null) : n'écrit QUE si la colonne est toujours vide (anti-course
        // avec une date dictée au vocal pendant la passe).
        const { error } = await supabase.from('prospects')
          .update({ date_relance: echeance })
          .eq('snapss_id', l.snapss_id)
          .is('date_relance', null);
        if (error) { console.warn(`[echeance] persist KO (${l.snapss_id}): ${error.message}`); continue; }
      }
      extracted++;
      if (onPatch) { try { onPatch(l.id, { date_relance: echeance }); } catch { /* cache seulement */ } }
      console.log(`[echeance] ${l.nom_entreprise || l.snapss_id} → rappel le ${echeance} (note du ${String(note.createdAt).slice(0, 10)})`);
    }
    // RE-PROJECTION de l'ancienneté sur le cache trieur : le cache vient d'être reconstruit
    // depuis la base (le champ synthétique note_attente_le a disparu) — on le repose pour TOUS
    // les leads connus de la map, pas seulement ceux re-fetchés cette passe. Jamais si une
    // date_relance existe, jamais si le lead a été appelé depuis la note (attente consommée).
    let attentes = 0;
    for (const l of leads || []) {
      if (!l || l.statut !== 'APPELER' || !l.snapss_id || l.date_relance) continue;
      const noteAt = _attenteBySnapssId.get(l.snapss_id);
      if (!noteAt) continue;
      if (l.dernier_appel_at && noteAt <= String(l.dernier_appel_at)) { _attenteBySnapssId.delete(l.snapss_id); continue; }
      const jour = parisDayStr(new Date(noteAt));
      if (!jour) continue;
      attentes++;
      if (onPatch) { try { onPatch(l.id, { note_attente_le: jour }); } catch { /* cache seulement */ } }
    }
    if (examined || attentes) console.log(`[echeance] passe finie : ${examined} examinés, ${extracted} échéances extraites, ${attentes} attentes datées (ancienneté)`);
    return { examined, extracted };
  } catch (e) {
    console.error('[echeance] passe KO:', e.message);
    return { examined: 0, extracted: 0 };
  } finally {
    _passRunning = false;
  }
}

module.exports = {
  extraireEcheance, runExtractionPass, derniereNote, ATTENTE_RE,
  _resetForTest: () => { _checkedAt.clear(); _attenteBySnapssId.clear(); },
};
