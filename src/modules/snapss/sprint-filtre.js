/**
 * snapss/sprint-filtre.js — Sprints filtrés : « go [N] [filtre] » (décisions Arthur 2026-07-16).
 *
 * UN seul filtre à la fois. Le tri par priorité du trieur reste INTACT : le filtre s'applique
 * sur la file déjà triée. Règles produit :
 *  - Un RDV dû (interruption en tête de file) passe TOUJOURS, même hors filtre (Q5b : oui).
 *  - Fenêtres métier : option B — si la file filtrée est vide UNIQUEMENT à cause des fenêtres,
 *    on avertit avec les créneaux et on propose de forcer (Arthur décide, jamais silencieux).
 *
 * Filtres V1 (validés) : metier (resto, coiffeur, institut, retail, garage…) · statut
 * (nrp1/2/3, nrp, nouveau, appeler, acloser, noshow, gagne) · segment cb (« Gratuit + carte »,
 * CB ajoutée = haute intention). Pas de combinaison.
 */

'use strict';

const { creneauxPourMetier, fmtCreneauMin, garageRe, boulangerieRe } = require('../../data/snapss-catalog');

// mot-clé (tapé par le closer, insensible casse/accents) → définition du filtre
const FILTRES = {};
function def(mots, filtre) { for (const m of mots) FILTRES[m] = filtre; }
def(['resto', 'restos', 'restaurant', 'restaurants'], { key: 'restaurant', type: 'metier', value: 'restaurant', label: 'restos' });
def(['coiffeur', 'coiffeurs', 'barber', 'barbers', 'barbier', 'barbiers'], { key: 'coiffeur', type: 'metier', value: 'coiffeur', label: 'coiffeurs' });
def(['institut', 'instituts'], { key: 'institut', type: 'metier', value: 'institut', label: 'instituts' });
def(['retail'], { key: 'retail', type: 'metier', value: 'retail', label: 'retail' });
def(['tatoueur', 'tatoueurs'], { key: 'tatoueur', type: 'metier', value: 'tatoueur', label: 'tatoueurs' });
def(['coach', 'coachs', 'coaches'], { key: 'coach', type: 'metier', value: 'coach', label: 'coachs' });
def(['garage', 'garages'], { key: 'garage', type: 'garage', label: 'garages' });
// Boulangerie : détection par NOM (metier autre/null), comme garage — mais SANS fenêtre
// stricte (boulangerie reste "journée", choix conscient 2026-07-21) → jamais d'avertissement
// hors créneau pour ce filtre.
def(['boulangerie', 'boulangeries', 'boulanger', 'boulangers'], { key: 'boulangerie', type: 'boulangerie', label: 'boulangeries' });
def(['nrp1'], { key: 'nrp1', type: 'statuts', value: ['NRP_1'], label: 'NRP_1' });
def(['nrp2'], { key: 'nrp2', type: 'statuts', value: ['NRP_2'], label: 'NRP_2' });
def(['nrp3'], { key: 'nrp3', type: 'statuts', value: ['NRP_3'], label: 'NRP_3' });
def(['nrp', 'nrps'], { key: 'nrp', type: 'statuts', value: ['NRP_1', 'NRP_2', 'NRP_3'], label: 'NRP (1-3)' });
def(['nouveau', 'nouveaux'], { key: 'nouveau', type: 'statuts', value: ['NOUVEAU'], label: 'nouveaux' });
def(['appeler'], { key: 'appeler', type: 'statuts', value: ['APPELER'], label: 'APPELER' });
def(['acloser', 'a_closer', 'closer'], { key: 'acloser', type: 'statuts', value: ['A_CLOSER'], label: 'à closer' });
def(['noshow', 'no_show'], { key: 'noshow', type: 'statuts', value: ['NO_SHOW'], label: 'no-show' });
def(['gagne', 'gagnes', 'client', 'clients'], { key: 'gagne', type: 'statuts', value: ['GAGNE'], label: 'clients gagnés' });
def(['cb', 'carte', 'cartes'], { key: 'cb', type: 'segment', value: 'Gratuit + carte', label: 'CB ajoutée (Gratuit + carte)' });

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Récupère la définition d'un filtre par sa clé (pour la reprise de sprint). */
function filtreParKey(key) {
  return Object.values(FILTRES).find((f) => f.key === key) || null;
}

/**
 * Parse un texte « go [N] [filtre] » (aussi « go [filtre] [N] »). "reset" est géré en amont.
 * @returns {?{n:?number, filtre:?Object, motInconnu:?string}} null si ce n'est pas un "go"
 */
function parseGo(text) {
  const t = fold(text).trim().replace(/[!.?]+$/, '').trim();
  const m = t.match(/^go\b\s*(.*)$/);
  if (!m) return null;
  let n = null;
  let filtre = null;
  let motInconnu = null;
  for (let tok of m[1].split(/\s+/).filter(Boolean)) {
    tok = tok.replace(/^[.,;:!?«»"']+|[.,;:!?«»"']+$/g, ''); // « go, 15 resto » toléré
    if (!tok) continue;
    if (/^\d{1,3}$/.test(tok) && n === null) { n = parseInt(tok, 10); continue; }
    if (FILTRES[tok] && !filtre) { filtre = FILTRES[tok]; continue; }
    motInconnu = motInconnu || tok;
  }
  return { n, filtre, motInconnu };
}

/**
 * Le lead matche-t-il le filtre ? Les INTERRUPTIONS passent toujours (Q5b) : un RDV_PRIS de la
 * file est par construction un RDV dû, et un A_CLOSER avec rdv_datetime suit le même régime.
 */
function matchLead(lead, filtre) {
  if (!filtre) return true;
  if (lead.statut === 'RDV_PRIS') return true; // RDV dû → interrompt même un sprint filtré
  if (lead.statut === 'A_CLOSER' && lead.rdv_datetime) return true;
  if (filtre.type === 'metier') return lead.metier === filtre.value;
  if (filtre.type === 'garage') {
    const m = lead.metier == null ? null : String(lead.metier).toLowerCase();
    return (m === null || m === 'autre') && garageRe.test(lead.nom_entreprise || '');
  }
  if (filtre.type === 'boulangerie') {
    // Même périmètre que garage (metier autre/null seulement) ; un lead qui matche AUSSI le
    // pattern garage reste un garage (précédence alignée sur detecterMetierParNom).
    const m = lead.metier == null ? null : String(lead.metier).toLowerCase();
    return (m === null || m === 'autre') && !garageRe.test(lead.nom_entreprise || '')
      && boulangerieRe.test(lead.nom_entreprise || '');
  }
  if (filtre.type === 'statuts') return filtre.value.includes(lead.statut);
  if (filtre.type === 'segment') return lead.segment === filtre.value;
  return true;
}

/** Applique le filtre sur une file déjà triée (ordre conservé). */
function filtrerFile(file, filtre) {
  if (!filtre) return file;
  return (file || []).filter((l) => matchLead(l, filtre));
}

/** "10h-11h15 et 14h-18h" pour l'avertissement hors fenêtre (metier strict), sinon null. */
function fenetresLabel(filtre) {
  const metier = filtre && (filtre.type === 'metier' ? filtre.value : (filtre.type === 'garage' ? null : null));
  if (filtre && filtre.type === 'garage') return '18h-20h';
  if (!metier) return null;
  const wins = creneauxPourMetier(metier);
  if (!Array.isArray(wins)) return null; // métier "journée" → jamais hors fenêtre
  return wins.map(([a, b]) => `${fmtCreneauMin(a)}-${fmtCreneauMin(b)}`).join(' et ');
}

module.exports = { parseGo, matchLead, filtrerFile, filtreParKey, fenetresLabel, FILTRES };
